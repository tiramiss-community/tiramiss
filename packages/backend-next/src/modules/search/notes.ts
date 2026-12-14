/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { packJoinedNotePage } from '../note/public.js';
import { planPagination } from '../shared/pagination.js';
import type { JoinedNotePage } from '../note/public.js';
import type { PaginationInput, PaginationPlan } from '../shared/pagination.js';

export interface MiFulltextSearchInput extends PaginationInput {
	query: string;
	limit: number;
	userId: string | null;
	channelId: string | null;
	host?: string;
	rangeStartAt?: number | null;
	rangeEndAt?: number | null;
}

export interface MiTagSearchInput extends PaginationInput {
	tag?: string;
	query?: string[][];
	limit: number;
	withFiles: boolean;
	reply: boolean | null;
	renote: boolean | null;
	poll: boolean | null;
}

export type MiNoteSearchFilters =
	| { kind: 'fulltext'; provider: 'sqlLike' | 'sqlPgroonga'; query: string; userId: string | null; channelId: string | null; host?: string; rangeStartId?: string; rangeEndId?: string }
	| { kind: 'tags'; groups: readonly (readonly string[])[]; reply: boolean | null; renote: boolean | null; withFiles: boolean; poll: boolean | null };

export interface MiNoteSearchPorts {
	canSearchNotes(viewerId: string | null, now: number): Promise<boolean>;
	readPage(filters: MiNoteSearchFilters, page: PaginationPlan, limit: number, viewerId: string | null): Promise<JoinedNotePage>;
}

export class MiNoteSearchError extends Error {
	constructor() {
		super('Search of notes unavailable.');
	}
}

export function createNoteSearch(ports: MiNoteSearchPorts, provider: string, idFromDate: (date: number) => string) {
	return {
		async fulltext(input: MiFulltextSearchInput, viewerId: string | null, now: number) {
			const page = planPagination({
				sinceId: input.sinceId ?? (input.sinceDate ? idFromDate(input.sinceDate) : undefined),
				untilId: input.untilId ?? (input.untilDate ? idFromDate(input.untilDate) : undefined),
			}, idFromDate);
			if (!await ports.canSearchNotes(viewerId, now)) {
				throw new MiNoteSearchError();
			}
			if (provider !== 'sqlLike' && provider !== 'sqlPgroonga') {
				return [];
			}

			const { query, userId, channelId, host, rangeStartAt, rangeEndAt } = input;
			const selected = await ports.readPage({
				kind: 'fulltext', provider, query, userId, channelId, host,
				rangeStartId: rangeStartAt == null ? undefined : idFromDate(rangeStartAt - 1),
				rangeEndId: rangeEndAt == null ? undefined : idFromDate(rangeEndAt + 1),
			}, page, input.limit, viewerId);
			return packJoinedNotePage(selected, viewerId, now, idFromDate);
		},
		async tags(input: MiTagSearchInput, viewerId: string | null, now: number) {
			const page = planPagination(input, idFromDate);
			const groups = ('tag' in input ? [[input.tag!]] : input.query!).map(group => group.map(tag => {
				const normalized = tag.normalize('NFKC').toLowerCase();
				if (/[\0\x08\x09\x1a\n\r"'\\%]/.test(normalized)) {
					throw new Error('Injection');
				}
				return normalized;
			}));
			const { reply, renote, withFiles, poll } = input;
			const selected = await ports.readPage({ kind: 'tags', groups, reply, renote, withFiles, poll }, page, input.limit, viewerId);
			return packJoinedNotePage(selected, viewerId, now, idFromDate);
		},
	};
}
