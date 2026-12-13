/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { planPagination } from '../shared/pagination.js';
import { readNotePlan } from './read-plan.js';
import { renderNote } from './render-note.js';
import type { PaginationInput, PaginationPlan } from '../shared/pagination.js';
import type { NoteFacts, NoteFactsReader } from './model.js';

export type PublicTimeline = 'local' | 'global';

export interface PublicTimelineInput extends PaginationInput {
	limit: number;
	withFiles: boolean;
	withRenotes: boolean;
	withReplies?: boolean;
	allowPartial?: boolean;
}

type LocalTimelineList = 'localTimeline' | 'localTimelineWithFiles' | 'localTimelineWithReplies' | `localTimelineWithReplyTo:${string}`;

interface Policy {
	enableFanoutTimeline: boolean;
	enableFanoutTimelineDbFallback: boolean;
	ugcVisibilityForVisitor: 'none' | 'local' | 'all';
	blockedHosts: readonly string[];
}

interface RelatedUser {
	host: string | null;
	isSuspended: boolean;
}

interface NoteRelations {
	userId: string;
	replyUserId: string | null;
	renoteUserId: string | null;
	reply?: { userId: string } | null;
	renote?: { userId: string } | null;
}

interface TimelineCandidate extends NoteRelations {
	note: NoteFacts;
	user: RelatedUser;
	reply: { userId: string; author: RelatedUser | null } | null;
	renote: (NoteRelations & { author: RelatedUser | null; channelId: string | null }) | null;
	replyUserHost: string | null;
	renoteUserHost: string | null;
}

interface ViewerFilters {
	muted: ReadonlySet<string>;
	renoteMuted: ReadonlySet<string>;
	blocking: ReadonlySet<string>;
	mutedInstances: ReadonlySet<string>;
	mutedChannels: ReadonlySet<string>;
}

export interface PublicTimelinePorts {
	policies(viewerId: string | null, now: number): Promise<{ ltlAvailable: boolean; gtlAvailable: boolean }>;
	settings(): Promise<Policy>;
	lists(names: readonly LocalTimelineList[]): Promise<string[][]>;
	readDb(timeline: PublicTimeline, input: PublicTimelineInput, page: PaginationPlan, policy: Policy, viewerId: string | null): Promise<NoteFacts[]>;
	readCandidates(ids: readonly string[]): Promise<TimelineCandidate[]>;
	viewerFilters(viewerId: string): Promise<ViewerFilters>;
	packer: Pick<NoteFactsReader, 'readNotes' | 'readMaterials'>;
}

export class PublicTimelineError extends Error {
	constructor(readonly code: 'LTL_DISABLED' | 'GTL_DISABLED' | 'BOTH_WITH_REPLIES_AND_WITH_FILES') {
		super(code);
	}
}

function matchesUser(note: NoteRelations, ids: ReadonlySet<string>) {
	const replyUserId = note.replyUserId ?? note.reply?.userId;
	const renoteUserId = note.renoteUserId ?? note.renote?.userId;
	return ids.has(note.userId) || (replyUserId != null && ids.has(replyUserId)) || (renoteUserId != null && ids.has(renoteUserId));
}

function isAllowed(candidate: TimelineCandidate, policy: Policy, viewer: ViewerFilters | null, withRenotes: boolean) {
	const { note, userId, replyUserId, renoteUserId, reply, renote, user } = candidate;
	const pureRenote = note.renoteId !== null && note.text === null && note.cw === null && note.replyId === null && !note.hasPoll && note.fileIds.length === 0;
	if (pureRenote && (!withRenotes || viewer?.renoteMuted.has(userId))) {
		return false;
	}
	if (viewer) {
		if (matchesUser(candidate, viewer.blocking) || matchesUser(candidate, viewer.muted)
			|| (renote && (matchesUser(renote, viewer.blocking) || matchesUser(renote, viewer.muted)))) {
			return false;
		}
		if ([user.host, reply?.author?.host, renote?.author?.host].some(host => viewer.mutedInstances.has(host ?? ''))) {
			return false;
		}
		if ([note.channelId, renote?.channelId].some(channelId => channelId && viewer.mutedChannels.has(channelId))) {
			return false;
		}
	} else if (policy.ugcVisibilityForVisitor === 'none' || (policy.ugcVisibilityForVisitor === 'local' && note.userHost !== null)) {
		return false;
	}

	const blockedHost = (host: string | null) => host !== null && policy.blockedHosts.some(blocked => `.${host.toLowerCase()}`.endsWith(`.${blocked}`));
	return !user.isSuspended && !blockedHost(note.userHost)
		&& (userId === replyUserId || (!reply?.author?.isSuspended && !blockedHost(candidate.replyUserHost)))
		&& (userId === renoteUserId || (!renote?.author?.isSuspended && !blockedHost(candidate.renoteUserHost)));
}

async function readLocalFanout(ports: PublicTimelinePorts, input: PublicTimelineInput, page: PaginationPlan, policy: Policy, viewerId: string | null) {
	const { sinceId, untilId, order } = page;
	const names: LocalTimelineList[] = input.withFiles ? ['localTimelineWithFiles'] : ['localTimeline'];
	if (input.withReplies) {
		names.push('localTimelineWithReplies');
	} else if (viewerId && !input.withFiles) {
		names.push(`localTimelineWithReplyTo:${viewerId}`);
	}
	const lists = await ports.lists(names);
	const ids = [...new Set(lists.flat())]
		.filter(id => (!sinceId || id > sinceId) && (!untilId || id < untilId))
		.sort((a, b) => order === 'ASC' ? (a < b ? -1 : 1) : (a > b ? -1 : 1));

	const fallback = (bounds: PaginationPlan, limit: number) => policy.enableFanoutTimelineDbFallback
		? ports.readDb('local', { ...input, limit }, bounds, policy, viewerId)
		: Promise.resolve([]);
	const oldest = order === 'ASC' ? ids[0] : ids.at(-1);
	if (oldest === undefined || (sinceId && sinceId < oldest)) {
		return fallback(page, input.limit);
	}

	const viewer = viewerId === null ? null : await ports.viewerFilters(viewerId);
	const notes: NoteFacts[] = [];
	let offset = 0;
	let successRate = 1;
	while (offset < ids.length) {
		const remaining = input.limit - notes.length;
		const batch = ids.slice(offset, offset + Math.ceil(remaining * Math.min(1.1 / successRate, 3)));
		offset += batch.length;
		const accepted = new Map((await ports.readCandidates(batch))
			.filter(candidate => isAllowed(candidate, policy, viewer, input.withRenotes)).map(candidate => [candidate.note.id, candidate.note]));
		notes.push(...batch.flatMap(id => accepted.has(id) ? [accepted.get(id)!] : []));
		successRate = accepted.size / batch.length;
		if (input.allowPartial ? notes.length > 0 : notes.length >= input.limit) {
			return notes.slice(0, input.limit);
		}
	}

	const last = ids.at(-1)!;
	const bounds = order === 'ASC' ? { ...page, sinceId: last } : { ...page, untilId: last };
	return [...notes, ...await fallback(bounds, input.limit - notes.length)];
}

export function createPublicTimelines(ports: PublicTimelinePorts, idFromDate: (date: number) => string) {
	return async (timeline: PublicTimeline, input: PublicTimelineInput, viewerId: string | null, now: number) => {
		// LTL converts both bounds independently. GTL uses QueryService's ID precedence.
		const page = planPagination(timeline === 'local' ? {
			untilId: input.untilId ?? (input.untilDate ? idFromDate(input.untilDate) : undefined),
			sinceId: input.sinceId ?? (input.sinceDate ? idFromDate(input.sinceDate) : undefined),
		} : input, idFromDate);
		const policies = await ports.policies(viewerId, now);
		if (timeline === 'local' ? !policies.ltlAvailable : !policies.gtlAvailable) {
			throw new PublicTimelineError(timeline === 'local' ? 'LTL_DISABLED' : 'GTL_DISABLED');
		}
		if (timeline === 'local' && input.withReplies && input.withFiles) {
			throw new PublicTimelineError('BOTH_WITH_REPLIES_AND_WITH_FILES');
		}

		const settings = await ports.settings();
		const roots = timeline === 'local' && settings.enableFanoutTimeline
			? await readLocalFanout(ports, input, page, settings, viewerId)
			: await ports.readDb(timeline, input, page, settings, viewerId);
		if (roots.length === 0) {
			return [];
		}

		const selected = new Map(roots.map(note => [note.id, note]));
		const ids = roots.map(note => note.id);
		const notes = await readNotePlan(ids, async missing => {
			const references = missing.filter(id => !selected.has(id));
			return [
				...missing.flatMap(id => selected.has(id) ? [selected.get(id)!] : []),
				...await ports.packer.readNotes(references),
			];
		}, { perRoot: true });
		const materials = await ports.packer.readMaterials(notes, viewerId, now);
		return ids.map(id => renderNote(id, materials, viewerId, now));
	};
}
