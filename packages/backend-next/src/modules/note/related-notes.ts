/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { planPagination } from '../shared/pagination.js';
import { packNotePage } from './pack-note-page.js';
import type { PaginationInput, PaginationPlan } from '../shared/pagination.js';
import type { NoteFacts, NoteFactsReader } from './model.js';
import type { PackManyReactionSource } from './pack-many-reactions.js';

export type RelatedNoteList = 'children' | 'replies' | 'renotes';

export interface RelatedNotesInput extends PaginationInput {
	noteId: string;
	limit: number;
	offset?: number;
}

interface RelatedNoteSettings {
	ugcVisibilityForVisitor: 'none' | 'local' | 'all';
	blockedHosts: readonly string[];
}

type NotePacker = Pick<NoteFactsReader, 'readNotes' | 'readMaterials'>;
type JoinedRelatedNote = { note: NoteFacts; hasJoinedReply: boolean; joinedRenote: NoteFacts | null };

export interface RelatedNotesPorts {
	settings(): Promise<RelatedNoteSettings>;
	readNote(id: string): Promise<NoteFacts | null>;
	readPage(kind: RelatedNoteList, input: RelatedNotesInput, page: PaginationPlan, settings: RelatedNoteSettings, viewerId: string | null): Promise<{ roots: JoinedRelatedNote[]; reader: NotePacker }>;
	packer: NotePacker;
}

export class RelatedNoteNotFound extends Error {}

function reactionSource({ note, hasJoinedReply, joinedRenote }: JoinedRelatedNote): PackManyReactionSource {
	// Pinned packMany tests the joined rows, which may be absent even when an ID is stored.
	if (joinedRenote && !hasJoinedReply && note.text === null && note.cw === null && note.fileIds.length === 0 && !note.hasPoll) {
		return { note: joinedRenote, skipAgeCheck: true };
	}
	return { note, skipAgeCheck: false };
}

export function createRelatedNotes(ports: RelatedNotesPorts, idFromDate: (date: number) => string) {
	async function requireNote(id: string) {
		const note = await ports.readNote(id);
		if (!note) {
			throw new RelatedNoteNotFound();
		}
		return note;
	}

	return async (kind: RelatedNoteList | 'conversation', input: RelatedNotesInput, viewerId: string | null, now: number) => {
		if (kind === 'conversation') {
			if (viewerId === null && (await ports.settings()).ugcVisibilityForVisitor === 'none') {
				return [];
			}

			const note = await requireNote(input.noteId);
			const roots: NoteFacts[] = [];
			const visited = new Set([note.id]);
			let id = note.replyId;
			let position = 0;
			while (id && roots.length < input.limit) {
				if (visited.has(id)) {
					throw new Error('NOTE_REFERENCE_CYCLE');
				}
				visited.add(id);
				const parent = await ports.readNote(id);
				if (!parent) {
					break;
				}
				if (++position > (input.offset ?? 0)) {
					roots.push(parent);
				}
				id = parent.replyId;
			}
			return packNotePage(roots, ports.packer, viewerId, now, {
				sources: roots.map(note => ({ note, skipAgeCheck: false })),
				olderThanId: viewerId ? idFromDate(now - 2000) : undefined,
			});
		}

		if (kind === 'renotes') {
			await requireNote(input.noteId);
		}
		const { roots, reader } = await ports.readPage(kind, input, planPagination(input, idFromDate), await ports.settings(), viewerId);
		return packNotePage(roots.map(root => root.note), reader, viewerId, now, {
			sources: roots.map(reactionSource),
			olderThanId: viewerId ? idFromDate(now - 2000) : undefined,
		});
	};
}
