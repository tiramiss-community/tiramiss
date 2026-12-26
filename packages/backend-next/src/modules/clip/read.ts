/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { compileInput, requireCredential } from '../access/public.js';
import { packNotePage } from '../note/public.js';
import { planPagination } from '../shared/pagination.js';
import { ClipError, renderClip } from './public.js';
import type { AccessRequest } from '../access/public.js';
import type { NoteFacts, NoteFactsReader } from '../note/public.js';
import type { PaginationInput, PaginationPlan } from '../shared/pagination.js';
import type { ClipPorts, ClipRow, ClipMaterial } from './public.js';

interface MiClipPage extends PaginationInput {
	limit: number;
}

interface MiClipNotePage extends MiClipPage {
	clipId: string;
	search?: string | null;
}

export interface MiClipReadPorts extends Pick<ClipPorts, 'find' | 'readActor' | 'createdAtFromId' | 'now'> {
	findPage(userId: string, publicOnly: boolean, limit: number, page: PaginationPlan): Promise<ClipRow[]>;
	findFavorites(userId: string): Promise<ClipRow[]>;
	noteExists(id: string): Promise<boolean>;
	findPublicClipsForNote(noteId: string): Promise<ClipRow[]>;
	loadMany(rows: readonly ClipRow[], viewerId: string | null): Promise<ReadonlyMap<string, ClipMaterial>>;
	readClipNotes(input: MiClipNotePage, page: PaginationPlan, viewerId: string | null): Promise<{
		rows: { note: NoteFacts; hasJoinedReply: boolean; joinedRenote: NoteFacts | null }[];
		reader: Pick<NoteFactsReader, 'readNotes' | 'readMaterials'>;
	}>;
}

const identifier = { type: 'string', format: 'misskey:id' };
const pagination = {
	limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
	sinceId: identifier, untilId: identifier, sinceDate: { type: 'integer' }, untilDate: { type: 'integer' },
};
const ownInput = compileInput<MiClipPage>({ type: 'object', properties: pagination });
const favoritesInput = compileInput({ type: 'object', properties: {} });
const userInput = compileInput<MiClipPage & { userId: string }>({ type: 'object', properties: { ...pagination, userId: identifier }, required: ['userId'] });
const noteInput = compileInput<{ noteId: string }>({ type: 'object', properties: { noteId: identifier }, required: ['noteId'] });
const clipNotesInput = compileInput<MiClipNotePage>({
	type: 'object',
	properties: { ...pagination, clipId: identifier, search: { type: 'string', minLength: 1, maxLength: 100, nullable: true } },
	required: ['clipId'],
});

export function createClipRead(ports: MiClipReadPorts, idFromDate: (date: number) => string) {
	async function authorize(access: AccessRequest) {
		const actor = requireCredential(access.credential);
		access.authorizeFacts(await ports.readActor(actor.userId));
		return actor.userId;
	}

	async function packMany(rows: ClipRow[], viewerId: string | null) {
		const packed: ReturnType<typeof renderClip>[] = [];
		// Favorites has no limit. Bound each material lookup and preserve the selected row order.
		for (let offset = 0; offset < rows.length; offset += 100) {
			const batch = rows.slice(offset, offset + 100);
			const materials = await ports.loadMany(batch, viewerId);
			packed.push(...batch.map(row => renderClip(row, materials.get(row.id)!, ports.createdAtFromId)));
		}
		return packed;
	}

	return {
		async owned(access: AccessRequest, raw: unknown) {
			const viewerId = await authorize(access);
			const input = ownInput(raw);
			return packMany(await ports.findPage(viewerId, false, input.limit, planPagination(input, idFromDate)), viewerId);
		},
		async favorites(access: AccessRequest, raw: unknown) {
			const viewerId = await authorize(access);
			favoritesInput(raw);
			// The favorite relationship can survive a change to the clip's public flag.
			return packMany(await ports.findFavorites(viewerId), viewerId);
		},
		async byUser(access: AccessRequest, raw: unknown) {
			const input = userInput(raw);
			const rows = await ports.findPage(input.userId, true, input.limit, planPagination(input, idFromDate));
			return packMany(rows, access.credential?.userId ?? null);
		},
		async byNote(access: AccessRequest, raw: unknown) {
			const input = noteInput(raw);
			if (!await ports.noteExists(input.noteId)) {
				throw new ClipError('NO_SUCH_NOTE', '47db1a1c-b0af-458d-8fb4-986e4efafe1e', 'No such note.');
			}
			return packMany(await ports.findPublicClipsForNote(input.noteId), access.credential?.userId ?? null);
		},
		async notes(access: AccessRequest, raw: unknown) {
			const viewerId = access.credential?.userId ?? null;
			const input = clipNotesInput(raw);
			const clip = await ports.find(input.clipId);
			if (!clip || (!clip.isPublic && clip.userId !== viewerId)) {
				throw new ClipError('NO_SUCH_CLIP', '1d7645e6-2b6d-4635-b0fe-fe22b0e72e00', 'No such clip.');
			}
			const { rows, reader } = await ports.readClipNotes(input, planPagination(input, idFromDate), viewerId);
			const now = ports.now();
			return packNotePage(rows.map(row => row.note), reader, viewerId, now, {
				sources: rows.map(({ note, hasJoinedReply, joinedRenote }) => {
					if (joinedRenote && !hasJoinedReply && note.text === null && note.cw === null && note.fileIds.length === 0 && !note.hasPoll) {
						return { note: joinedRenote, skipAgeCheck: true };
					}
					return { note, skipAgeCheck: false };
				}),
				olderThanId: viewerId ? idFromDate(now - 2000) : undefined,
			});
		},
	};
}
