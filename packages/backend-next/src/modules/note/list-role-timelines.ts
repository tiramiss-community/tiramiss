/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { requireCredential } from '../access/public.js';
import { planPagination } from '../shared/pagination.js';
import { readFanoutTimeline } from './fanout-timeline.js';
import { packNotePage } from './pack-note-page.js';
import type { AccessRequest } from '../access/public.js';
import type { PaginationInput, PaginationPlan } from '../shared/pagination.js';
import type { MiFanoutTimelinePolicy, MiFanoutTimelinePorts } from './fanout-timeline.js';
import type { NoteFacts, NoteFactsReader } from './model.js';

export interface MiTimelinePageInput extends PaginationInput {
	limit: number;
}

export interface MiListTimelineInput extends MiTimelinePageInput {
	listId: string;
	allowPartial: boolean;
	includeMyRenotes: boolean;
	includeRenotedMyNotes: boolean;
	includeLocalRenotes: boolean;
	withFiles: boolean;
	withRenotes: boolean;
}

export interface MiRoleTimelineInput extends MiTimelinePageInput {
	roleId: string;
}

export interface MiListRoleTimelinePorts extends MiFanoutTimelinePorts {
	readActor(userId: string): Promise<{ isSuspended: boolean }>;
	ownsList(listId: string, viewerId: string): Promise<boolean>;
	readPublicRole(roleId: string): Promise<{ isExplorable: boolean } | null>;
	readRoleIds(roleId: string): Promise<string[]>;
	settings(): Promise<MiFanoutTimelinePolicy & { enableFanoutTimeline: boolean; enableFanoutTimelineDbFallback: boolean }>;
	readListDb(input: MiListTimelineInput, page: PaginationPlan, limit: number, viewerId: string, blockedHosts: readonly string[], now: number): Promise<NoteFacts[]>;
	readRoleNotes(ids: readonly string[], viewerId: string, blockedHosts: readonly string[], now: number): Promise<NoteFacts[]>;
	packer: Pick<NoteFactsReader, 'readNotes' | 'readMaterials'>;
}

export class MiListRoleTimelineError extends Error {
	constructor(readonly code: 'NO_SUCH_LIST' | 'NO_SUCH_ROLE') {
		super(code);
	}
}

export function createListRoleTimelines(ports: MiListRoleTimelinePorts, idFromDate: (time: number) => string) {
	async function authorize(access: AccessRequest) {
		const { userId } = requireCredential(access.credential);
		const actor = await ports.readActor(userId);
		access.authorizeFacts({ ...actor, isModerator: false, isAdministrator: false });
		return userId;
	}

	function pagination(input: MiTimelinePageInput) {
		return planPagination({
			sinceId: input.sinceId ?? (input.sinceDate ? idFromDate(input.sinceDate) : undefined),
			untilId: input.untilId ?? (input.untilDate ? idFromDate(input.untilDate) : undefined),
		}, idFromDate);
	}

	return {
		async list(access: AccessRequest, parse: () => MiListTimelineInput, now: number) {
			const viewerId = await authorize(access);
			const input = parse();
			const page = pagination(input);
			if (!await ports.ownsList(input.listId, viewerId)) {
				throw new MiListRoleTimelineError('NO_SUCH_LIST');
			}
			const settings = await ports.settings();
			// Producer selection and FanoutTimelineEndpointService govern cached entries. The Renote inclusion flags are SQL filters.
			const readDb = (bounds: PaginationPlan, limit: number) => ports.readListDb(input, bounds, limit, viewerId, settings.blockedHosts, now);
			const roots = settings.enableFanoutTimeline
				? await readFanoutTimeline(ports, {
					names: [`${input.withFiles ? 'userListTimelineWithFiles' : 'userListTimeline'}:${input.listId}`],
					page, limit: input.limit, allowPartial: input.allowPartial, withRenotes: input.withRenotes, settings, viewerId,
					dbFallback: settings.enableFanoutTimelineDbFallback ? readDb : async () => [],
				})
				: await readDb(page, input.limit);
			return packNotePage(roots, ports.packer, viewerId, now, { olderThanId: idFromDate(now - 2000) });
		},
		async role(access: AccessRequest, parse: () => MiRoleTimelineInput, now: number) {
			const viewerId = await authorize(access);
			const input = parse();
			const page = pagination(input);
			const role = await ports.readPublicRole(input.roleId);
			if (role === null) {
				throw new MiListRoleTimelineError('NO_SUCH_ROLE');
			}
			if (!role.isExplorable) {
				return [];
			}

			const ids = await ports.readRoleIds(input.roleId);
			const { sinceId, untilId, order } = page;
			// Role treats missing and filtered candidates as slots in the Redis page.
			const selected = ids
				.filter(id => (!sinceId || id > sinceId) && (!untilId || id < untilId))
				.sort((a, b) => order === 'ASC' ? (a < b ? -1 : 1) : (a > b ? -1 : 1))
				.slice(0, input.limit);
			if (selected.length === 0) {
				return [];
			}

			const { blockedHosts } = await ports.settings();
			const roots = await ports.readRoleNotes(selected, viewerId, blockedHosts, now);
			return packNotePage(roots, ports.packer, viewerId, now, { olderThanId: idFromDate(now - 2000) });
		},
	};
}
