/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { packNotePage } from './pack-note-page.js';
import type { NoteFacts, NoteFactsReader } from './model.js';

export type FeaturedNoteScope =
	| { kind: 'global' }
	| { kind: 'channel'; channelId: string }
	| { kind: 'user'; userId: string };

export type ReadFeaturedRanking = (scope: FeaturedNoteScope, threshold: number) => Promise<string[]>;

export interface FeaturedNotesInput {
	limit: number;
	untilId?: string;
	channelId?: string | null;
}

interface FeaturedNoteSettings {
	ugcVisibilityForVisitor: 'none' | 'local' | 'all';
	blockedHosts: readonly string[];
}

interface FeaturedNoteCandidate {
	note: NoteFacts;
	replyUserId: string | null;
	renoteUserId: string | null;
	hasJoinedReply: boolean;
	joinedRenote: NoteFacts | null;
}

export interface FeaturedNotesPorts {
	ranking: ReadFeaturedRanking;
	settings(): Promise<FeaturedNoteSettings>;
	mutedOrBlocking(viewerId: string): Promise<ReadonlySet<string>>;
	readCandidates(ids: readonly string[], settings: FeaturedNoteSettings, guest: boolean): Promise<{
		candidates: FeaturedNoteCandidate[];
		reader: Pick<NoteFactsReader, 'readNotes' | 'readMaterials'>;
	}>;
}

const globalCacheMs = 30 * 60 * 1000;

export function createFeaturedNotes(ports: FeaturedNotesPorts, clock: () => number, idFromDate: (date: number) => string) {
	let globalCache: { ids: string[]; fetchedAt: number } | undefined;

	async function readGlobalRanking() {
		if (globalCache && clock() - globalCache.fetchedAt < globalCacheMs) {
			return globalCache.ids;
		}

		const ids = await ports.ranking({ kind: 'global' }, 100);
		globalCache = { ids, fetchedAt: clock() };
		return ids;
	}

	return async (input: FeaturedNotesInput, viewerId: string | null) => {
		const ids = input.channelId
			? await ports.ranking({ kind: 'channel', channelId: input.channelId }, 50)
			: await readGlobalRanking();
		const untilId = input.untilId;
		const candidates = untilId ? ids.filter(id => id < untilId) : ids;
		if (candidates.length === 0) {
			return [];
		}

		const excluded = viewerId === null ? null : await ports.mutedOrBlocking(viewerId);
		const { candidates: loaded, reader } = await ports.readCandidates(candidates, await ports.settings(), viewerId === null);
		const selected = loaded.filter(({ note, replyUserId, renoteUserId }) => !excluded
			|| !(excluded.has(note.userId) || (replyUserId !== null && excluded.has(replyUserId))
				|| (renoteUserId !== null && excluded.has(renoteUserId))))
			.sort((a, b) => a.note.id > b.note.id ? -1 : 1).slice(0, input.limit);

		const now = clock();
		return packNotePage(selected.map(({ note }) => note), reader, viewerId, now, {
			sources: selected.map(({ note, hasJoinedReply, joinedRenote }) => (
				joinedRenote && !hasJoinedReply && note.text === null && note.cw === null && note.fileIds.length === 0 && !note.hasPoll
					? { note: joinedRenote, skipAgeCheck: true }
					: { note, skipAgeCheck: false }
			)),
			olderThanId: viewerId === null ? undefined : idFromDate(now - 2000),
		});
	};
}
