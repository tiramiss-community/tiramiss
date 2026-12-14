/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { isChannelRelated } from '../channel/note-relation.js';
import type { PaginationPlan } from '../shared/pagination.js';
import type { NoteFacts } from './model.js';

export interface MiFanoutTimelinePolicy {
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

export interface MiFanoutTimelinePorts {
	lists(names: readonly string[]): Promise<string[][]>;
	readCandidates(ids: readonly string[]): Promise<TimelineCandidate[]>;
	viewerFilters(viewerId: string): Promise<ViewerFilters>;
}

function matchesUser(note: NoteRelations, ids: ReadonlySet<string>) {
	const replyUserId = note.replyUserId ?? note.reply?.userId;
	const renoteUserId = note.renoteUserId ?? note.renote?.userId;
	return ids.has(note.userId) || (replyUserId != null && ids.has(replyUserId)) || (renoteUserId != null && ids.has(renoteUserId));
}

function isAllowed(candidate: TimelineCandidate, policy: MiFanoutTimelinePolicy, viewer: ViewerFilters | null, withRenotes: boolean, ignoreAuthorChannelFromMute: boolean) {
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
		if (isChannelRelated({ channelId: note.channelId, renote }, viewer.mutedChannels, ignoreAuthorChannelFromMute)) {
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

export async function readFanoutTimeline(ports: MiFanoutTimelinePorts, options: {
	names: readonly string[];
	page: PaginationPlan;
	limit: number;
	allowPartial?: boolean;
	withRenotes: boolean;
	ignoreAuthorChannelFromMute?: boolean;
	settings: MiFanoutTimelinePolicy;
	viewerId: string | null;
	dbFallback(bounds: PaginationPlan, limit: number): Promise<NoteFacts[]>;
}): Promise<NoteFacts[]> {
	const { names, page, limit, allowPartial, withRenotes, ignoreAuthorChannelFromMute = false, settings, viewerId, dbFallback } = options;
	const { sinceId, untilId, order } = page;
	const lists = await ports.lists(names);
	const ids = [...new Set(lists.flat())]
		.filter(id => (!sinceId || id > sinceId) && (!untilId || id < untilId))
		.sort((a, b) => order === 'ASC' ? (a < b ? -1 : 1) : (a > b ? -1 : 1));

	const oldest = order === 'ASC' ? ids[0] : ids.at(-1);
	if (oldest === undefined || (sinceId && sinceId < oldest)) {
		return dbFallback(page, limit);
	}

	const viewer = viewerId === null ? null : await ports.viewerFilters(viewerId);
	const notes: NoteFacts[] = [];
	let offset = 0;
	let successRate = 1;
	while (offset < ids.length) {
		const remaining = limit - notes.length;
		const batch = ids.slice(offset, offset + Math.ceil(remaining * Math.min(1.1 / successRate, 3)));
		offset += batch.length;
		const accepted = new Map((await ports.readCandidates(batch))
			.filter(candidate => isAllowed(candidate, settings, viewer, withRenotes, ignoreAuthorChannelFromMute)).map(candidate => [candidate.note.id, candidate.note]));
		notes.push(...batch.flatMap(id => accepted.has(id) ? [accepted.get(id)!] : []));
		successRate = accepted.size / batch.length;
		if (allowPartial ? notes.length > 0 : notes.length >= limit) {
			return notes.slice(0, limit);
		}
	}

	const last = ids.at(-1)!;
	const bounds = order === 'ASC' ? { ...page, sinceId: last } : { ...page, untilId: last };
	return [...notes, ...await dbFallback(bounds, limit - notes.length)];
}
