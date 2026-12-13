/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { NoteFacts, NoteViewMaterials } from './model.js';

export interface PackManyReactionSource {
	note: NoteFacts;
	skipAgeCheck: boolean;
}

export function planPackManyReactions(
	sources: readonly PackManyReactionSource[],
	buffers: NoteViewMaterials['buffered'],
	viewerId: string,
	olderThanId: string,
) {
	const hints = new Map<string, string>();
	const lookup = new Set<string>();
	for (const { note, skipAgeCheck } of sources) {
		const buffered = buffers.get(note.id);
		const pairs = buffered?.pairs ?? [];
		const count = [...Object.values(note.reactions), ...Object.values(buffered?.deltas ?? {})].reduce((sum, value) => sum + value, 0);
		if ((!skipAgeCheck && note.id >= olderThanId) || count === 0) {
			hints.delete(note.id);
		} else if (count <= note.reactionPairs.length + pairs.length) {
			const pair = pairs.find(value => value.split('/')[0] === viewerId)
				?? note.reactionPairs.find(value => value.startsWith(viewerId));
			const reaction = pair?.split('/')[1];
			if (reaction) {
				hints.set(note.id, reaction);
			} else {
				hints.delete(note.id);
			}
		} else {
			lookup.add(note.id);
		}
	}

	return { hints, lookup };
}
