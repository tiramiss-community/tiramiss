/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput, requireCredential } from '../access/public.js';
import { readNotePlan, renderNote } from '../note/public.js';
import { planPagination } from '../shared/pagination.js';
import { DriveFileError } from './files.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { NoteFacts, NoteFactsReader } from '../note/public.js';
import type { PaginationInput, PaginationPlan } from '../shared/pagination.js';

export interface AttachedNotesInput extends PaginationInput {
	fileId: string;
	limit: number;
}
export interface AttachedNotesPorts {
	readActor(id: string, now: number): Promise<AccessFacts>;
	findFile(id: string, ownerId?: string): Promise<boolean>;
	readPage(fileId: string, pagination: PaginationPlan, limit: number): Promise<NoteFacts[]>;
	reader: Pick<NoteFactsReader, 'readNotes' | 'readMaterials'>;
	idFromDate(date: number): string;
}
const parse = compileInput<AttachedNotesInput>({ type: 'object', properties: {
	fileId: { type: 'string', format: 'misskey:id' }, limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
	sinceId: { type: 'string', format: 'misskey:id' }, untilId: { type: 'string', format: 'misskey:id' },
	sinceDate: { type: 'integer' }, untilDate: { type: 'integer' },
}, required: ['fileId'] });

export function createAttachedNotes(ports: AttachedNotesPorts) {
	return { async attachedNotes(access: AccessRequest, input: unknown, now: number) {
		const credential = requireCredential(access.credential);
		const actor = await ports.readActor(credential.userId, now);
		access.authorizeFacts(actor);
		const ps = parse(input);
		if (!await ports.findFile(ps.fileId, actor.isModerator ? undefined : credential.userId)) {
			throw new DriveFileError('NO_SUCH_FILE', 'c118ece3-2e4b-4296-99d1-51756e32d232', 'No such file.');
		}
		const roots = await ports.readPage(ps.fileId, planPagination(ps, ports.idFromDate), ps.limit);
		if (roots.length === 0) {
			return [];
		}
		const selected = new Map(roots.map(note => [note.id, note]));

		async function pack(ids: readonly string[]): Promise<Record<string, unknown>[]> {
			let notes: Map<string, NoteFacts>;
			try {
				notes = await readNotePlan(ids, async requested => {
					const missing = requested.filter(id => !selected.has(id));
					return [...requested.flatMap(id => selected.has(id) ? [selected.get(id)!] : []), ...(missing.length ? await ports.reader.readNotes(missing) : [])];
				});
			} catch (error) {
				// A full page may exceed the per-note guard even when each root is safe.
				if (!(error instanceof Error) || error.message !== 'NOTE_READ_BUDGET' || ids.length === 1) {
					throw error;
				}
				const middle = Math.ceil(ids.length / 2);
				return [...await pack(ids.slice(0, middle)), ...await pack(ids.slice(middle))];
			}
			const materials = await ports.reader.readMaterials(notes, credential.userId, now);
			return ids.map(id => renderNote(id, materials, credential.userId, now));
		}

		return pack(roots.map(note => note.id));
	} };
}
