/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { packNotePage } from './pack-note-page.js';
import type { NoteFacts, NoteFactsReader } from './model.js';

export type MiFeaturedNoteScope =
	| { kind: 'global' }
	| { kind: 'channel'; channelId: string }
	| { kind: 'user'; userId: string };

export type MiFeaturedRankingReader = (scope: MiFeaturedNoteScope, threshold: number) => Promise<string[]>;

export interface MiFeaturedNotesInput {
	limit: number;
	untilId?: string;
	channelId?: string | null;
}

interface MiFeaturedNoteSettings {
	ugcVisibilityForVisitor: 'none' | 'local' | 'all';
	blockedHosts: readonly string[];
}

interface MiFeaturedNoteCandidate {
	note: NoteFacts;
	replyUserId: string | null;
	renoteUserId: string | null;
	hasJoinedReply: boolean;
	joinedRenote: NoteFacts | null;
}

export interface MiFeaturedNotesPorts {
	ranking: MiFeaturedRankingReader;
	settings(): Promise<MiFeaturedNoteSettings>;
	mutedOrBlocking(viewerId: string): Promise<ReadonlySet<string>>;
	readCandidates(ids: readonly string[], settings: MiFeaturedNoteSettings, guest: boolean): Promise<{
		candidates: MiFeaturedNoteCandidate[];
		reader: Pick<NoteFactsReader, 'readNotes' | 'readMaterials'>;
	}>;
}

const globalCacheMs = 30 * 60 * 1000;

export function createFeaturedNotes(ports: MiFeaturedNotesPorts, clock: () => number, idFromDate: (date: number) => string) {
	let globalCache: { ids: string[]; fetchedAt: number } | undefined;

	async function readGlobalRanking() {
		if (globalCache && clock() - globalCache.fetchedAt < globalCacheMs) {
			return globalCache.ids;
		}

		const ids = await ports.ranking({ kind: 'global' }, 100);
		globalCache = { ids, fetchedAt: clock() };
		return ids;
	}

	return async (input: MiFeaturedNotesInput, viewerId: string | null) => {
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
