/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readNotePlan } from './read-plan.js';
import { planPackManyReactions } from './pack-many-reactions.js';
import { renderNote } from './render-note.js';
import type { NoteFacts, NoteFactsReader, NoteViewMaterials } from './model.js';
import type { PackManyReactionSource } from './pack-many-reactions.js';

export async function packNotePage(roots: readonly NoteFacts[], packer: Pick<NoteFactsReader, 'readNotes' | 'readMaterials'>, viewerId: string | null, now: number,
	packMany?: { sources: readonly PackManyReactionSource[]; olderThanId?: string },
) {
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
	const olderThanId = packMany?.olderThanId;
	if (!packMany) {
		const materials = await packer.readMaterials(notes, viewerId, now);
		return ids.map(id => renderNote(id, materials, viewerId, now));
	}

	const plan = (buffers: NoteViewMaterials['buffered']) => viewerId && olderThanId
		? planPackManyReactions(packMany.sources, buffers, viewerId, olderThanId)
		: { hints: new Map<string, string>(), lookup: new Set<string>() };
	const materials = await packer.readMaterials(notes, viewerId, now, undefined, {
		bufferedIds: packMany.sources.map(({ note }) => note.id),
		selectViewerIds: buffers => [...plan(buffers).lookup],
	});
	const { hints, lookup } = plan(materials.buffered);
	for (const id of lookup) {
		const reaction = materials.myReactions.get(id);
		if (reaction) {
			hints.set(id, reaction);
		} else {
			hints.delete(id);
		}
	}
	return ids.map(id => renderNote(id, materials, viewerId, now, true, { reactionHints: hints }));
}
