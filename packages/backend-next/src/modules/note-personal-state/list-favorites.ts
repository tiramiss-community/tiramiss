/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput, requireCredential } from '../access/public.js';
import { readNotePlan, renderNote } from '../note/public.js';
import { planPagination } from '../shared/pagination.js';
import type { NoteFacts, NoteFactsReader } from '../note/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { PaginationInput, PaginationPlan } from '../shared/pagination.js';

export interface FavoriteListInput extends PaginationInput { limit: number }
export interface FavoriteListReader {
	readPage(userId: string, input: FavoriteListInput, pagination: PaginationPlan): Promise<{
		favorites: { id: string; noteId: string }[];
		roots: NoteFacts[];
		reader: Pick<NoteFactsReader, 'readNotes' | 'readMaterials'>;
	}>;
}
const readInput = compileInput<FavoriteListInput>({
	type: 'object', properties: {
		limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
		sinceId: { type: 'string', format: 'misskey:id' }, untilId: { type: 'string', format: 'misskey:id' },
		sinceDate: { type: 'integer' }, untilDate: { type: 'integer' },
	}, required: [],
});

export function createListFavorites(ports: FavoriteListReader & {
	readActor(id: string, now: number): Promise<AccessFacts>;
	idFromDate(date: number): string;
	createdAtFromId(id: string): number;
}) {
	return { async execute(access: AccessRequest, raw: unknown, now: number) {
		const { userId } = requireCredential(access.credential);
		access.authorize(await ports.readActor(userId, now));
		const input = readInput(raw);
		const { favorites, roots, reader } = await ports.readPage(userId, input, planPagination(input, ports.idFromDate));
		if (favorites.length === 0) {
			return [];
		}
		const selected = new Map(roots.map(note => [note.id, note]));
		const notes = new Map<string, NoteFacts>();
		const fetched = new Set(selected.keys());
		// Upstream packs each favorite separately; one valid page must not consume
		// a shared 256-Note budget merely by containing independent references.
		for (const favorite of favorites) {
			const graph = await readNotePlan([favorite.noteId], async ids => {
				const missing = ids.filter(id => !fetched.has(id));
				if (missing.length) {
					for (const id of missing) {
						fetched.add(id);
					}
					for (const note of await reader.readNotes(missing)) {
						selected.set(note.id, note);
					}
				}
				return ids.flatMap(id => selected.has(id) ? [selected.get(id)!] : []);
			});
			for (const [id, note] of graph) {
				notes.set(id, note);
			}
		}
		const materials = await reader.readMaterials(notes, userId, now);
		return favorites.map(favorite => ({
			id: favorite.id,
			createdAt: new Date(ports.createdAtFromId(favorite.id)).toISOString(),
			noteId: favorite.noteId,
			note: renderNote(favorite.noteId, materials, userId, now),
		}));
	} };
}
