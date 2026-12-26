/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { compileInput, requireCredential } from '../access/public.js';
import { apContext } from '../federation/public.js';
import { planPagination } from '../shared/pagination.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { ModerationLogEntry } from '../audit/public.js';
import type { DeliverOne } from '../federation/public.js';
import type { PaginationInput, PaginationPlan } from '../shared/pagination.js';
import type { MiDetailedUserReader } from '../user-detail/public.js';

/** Actor and target facts already resolved by the local or ActivityPub caller. */
export interface MiAbuseReportFacts {
	targetUserId: string;
	targetUserHost: string | null;
	reporterId: string;
	reporterHost: string | null;
	comment: string;
}

export interface MiAbuseReportRow extends MiAbuseReportFacts {
	id: string;
	resolved: boolean;
	assigneeId: string | null;
	forwarded: boolean;
	resolvedAs: 'accept' | 'reject' | null;
	moderationNote: string;
}

export interface MiAbuseReportWriter {
	save(facts: readonly MiAbuseReportFacts[]): Promise<MiAbuseReportRow[]>;
}

export function createAbuseReportWriter(ports: {
	newId(): string;
	insert(row: MiAbuseReportFacts & { id: string }): Promise<MiAbuseReportRow>;
}): MiAbuseReportWriter {
	return {
		async save(facts) {
			const rows = facts.map(({ targetUserId, targetUserHost, reporterId, reporterHost, comment }) => ({
				id: ports.newId(), targetUserId, targetUserHost, reporterId, reporterHost, comment,
			}));
			const saved: MiAbuseReportRow[] = [];
			// Each successful insert survives a later failure. Callers must account for it before retrying.
			for (const row of rows) {
				saved.push(await ports.insert(row));
			}
			return saved;
		},
	};
}

type Origin = 'combined' | 'local' | 'remote';

export interface MiAbuseReportListInput extends PaginationInput {
	limit: number;
	state: string | null;
	reporterOrigin: Origin;
	targetUserOrigin: Origin;
}

const readList = compileInput<MiAbuseReportListInput>({
	type: 'object',
	properties: {
		limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
		sinceId: { type: 'string', format: 'misskey:id' },
		untilId: { type: 'string', format: 'misskey:id' },
		sinceDate: { type: 'integer' },
		untilDate: { type: 'integer' },
		state: { type: 'string', nullable: true, default: null },
		reporterOrigin: { type: 'string', enum: ['combined', 'local', 'remote'], default: 'combined' },
		targetUserOrigin: { type: 'string', enum: ['combined', 'local', 'remote'], default: 'combined' },
	},
	required: [],
});

const readUpdate = compileInput<{ reportId: string; moderationNote?: string }>({
	type: 'object',
	properties: {
		reportId: { type: 'string', format: 'misskey:id' },
		moderationNote: { type: 'string' },
	},
	required: ['reportId'],
});

const readForward = compileInput<{ reportId: string }>({
	type: 'object',
	properties: { reportId: { type: 'string', format: 'misskey:id' } },
	required: ['reportId'],
});

function renderFlag(actorId: string, object: string | null, content: string, selfUrl: string, activityId: string) {
	return {
		'@context': apContext,
		type: 'Flag',
		actor: `${selfUrl}/users/${actorId}`,
		content,
		object,
		id: `${selfUrl}/${activityId}`,
	};
}

export class AbuseReportNotFound extends Error {}

type DetailedUser = Awaited<ReturnType<MiDetailedUserReader['readOne']>>;

export function renderAbuseReport(
	row: MiAbuseReportRow,
	createdAtMs: number,
	users: { reporter: DetailedUser; targetUser: DetailedUser; assignee: DetailedUser | null },
) {
	return {
		id: row.id,
		createdAt: new Date(createdAtMs).toISOString(),
		comment: row.comment,
		resolved: row.resolved,
		reporterId: row.reporterId,
		targetUserId: row.targetUserId,
		assigneeId: row.assigneeId,
		...users,
		forwarded: row.forwarded,
		resolvedAs: row.resolvedAs,
		moderationNote: row.moderationNote,
	};
}

export function createAbuseReportAdministration(ports: {
	list(input: MiAbuseReportListInput, page: PaginationPlan): Promise<MiAbuseReportRow[]>;
	find(id: string): Promise<MiAbuseReportRow | null>;
	findOrFail(id: string): Promise<MiAbuseReportRow>;
	updateNote(id: string, moderationNote: string | undefined): Promise<void>;
	markForwarded(id: string): Promise<void>;
	readForwardTarget(id: string): Promise<{ uri: string | null; inbox: string | null }>;
	readSystemActor(): Promise<{ id: string }>;
	enqueueDelivery(request: DeliverOne): Promise<void>;
	deliveryFailed(error: unknown, reportId: string): void;
	selfUrl: string;
	newActivityId(): string;
	users: MiDetailedUserReader;
	authorizationFacts(id: string, now: number): Promise<AccessFacts>;
	createdAtFromId(id: string): number;
	idFromDate(date: number): string;
	appendAudit(entry: Omit<ModerationLogEntry, 'occurredAtMs'>): Promise<void>;
	auditFailed(error: unknown, reportId: string): void;
}) {
	const pending = new Set<Promise<void>>();

	function track(work: Promise<void>) {
		pending.add(work);
		void work.then(() => pending.delete(work), () => pending.delete(work));
	}

	async function requireReport(reportId: string) {
		if (await ports.find(reportId) === null) {
			throw new AbuseReportNotFound();
		}
		return ports.findOrFail(reportId);
	}

	async function authorize(access: AccessRequest, now: number) {
		const actor = requireCredential(access.credential);
		access.authorizeFacts(await ports.authorizationFacts(actor.userId, now));
		return actor.userId;
	}

	return {
		async list(access: AccessRequest, raw: unknown, now: number) {
			await authorize(access, now);
			const input = readList(raw);
			const rows = await ports.list(input, planPagination(input, ports.idFromDate));
			const ids = new Set<string>();
			for (const { reporterId, targetUserId, assigneeId } of rows) {
				ids.add(reporterId);
				ids.add(targetUserId);
				if (assigneeId !== null) {
					ids.add(assigneeId);
				}
			}
			const users = await ports.users.readMany([...ids], null, now);
			const byId = new Map(users.map(user => [user.id, user]));
			const readUser = (id: string) => byId.get(id) ?? ports.users.readOne(id, null, now);
			return Promise.all(rows.map(async row => {
				const [reporter, targetUser, assignee] = await Promise.all([
					readUser(row.reporterId),
					readUser(row.targetUserId),
					row.assigneeId ? readUser(row.assigneeId) : null,
				]);
				return renderAbuseReport(row, ports.createdAtFromId(row.id), { reporter, targetUser, assignee });
			}));
		},
		async updateNote(access: AccessRequest, raw: unknown, now: number) {
			const actorId = await authorize(access, now);
			const { reportId, moderationNote } = readUpdate(raw);
			const report = await requireReport(reportId);
			await ports.updateNote(reportId, moderationNote);

			if (moderationNote !== undefined && report.moderationNote !== moderationNote) {
				// Upstream acknowledges the note update independently of the audit insert.
				track(ports.appendAudit({
					actorId,
					type: 'updateAbuseReportNote',
					info: { reportId, report, before: report.moderationNote, after: moderationNote },
				}).catch(error => ports.auditFailed(error, reportId)));
			}
		},
		async forward(access: AccessRequest, raw: unknown, now: number) {
			const actorId = await authorize(access, now);
			const { reportId } = readForward(raw);
			const report = await requireReport(reportId);
			if (report.targetUserHost === null) {
				throw new Error('The target user host is null.');
			}
			if (report.forwarded) {
				throw new Error('The report has already been forwarded.');
			}

			// The committed flag survives failures during actor lookup, rendering or delivery.
			await ports.markForwarded(report.id);
			const { id: systemActorId } = await ports.readSystemActor();
			const { uri, inbox } = await ports.readForwardTarget(report.targetUserId);
			const activity = renderFlag(systemActorId, uri, report.comment, ports.selfUrl, ports.newActivityId());

			track(ports.enqueueDelivery({
				user: { id: systemActorId }, activity, to: inbox, isSharedInbox: false,
			}).catch(error => ports.deliveryFailed(error, reportId)));
			track(ports.appendAudit({
				actorId,
				type: 'forwardAbuseReport',
				info: { reportId: report.id, report },
			}).catch(error => ports.auditFailed(error, reportId)));
		},
		async idle() {
			await Promise.allSettled(pending);
		},
	};
}
