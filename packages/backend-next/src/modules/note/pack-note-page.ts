/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readNotePlan } from './read-plan.js';
import { renderNote } from './render-note.js';
import type { NoteFacts, NoteFactsReader } from './model.js';

export async function packNotePage(roots: readonly NoteFacts[], packer: Pick<NoteFactsReader, 'readNotes' | 'readMaterials'>, viewerId: string | null, now: number) {
	if (roots.length === 0) {
		return [];
	}

	const selected = new Map(roots.map(note => [note.id, note]));
	const ids = roots.map(note => note.id);
	const notes = await readNotePlan(ids, async missing => {
		const references = missing.filter(id => !selected.has(id));
		return [
			...missing.flatMap(id => selected.has(id) ? [selected.get(id)!] : []),
			...(references.length > 0 ? await packer.readNotes(references) : []),
		];
	}, { perRoot: true });
	const materials = await packer.readMaterials(notes, viewerId, now);
	return ids.map(id => renderNote(id, materials, viewerId, now));
}
