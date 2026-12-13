/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createNoteReader, noteFactsFromRow } from './note-reader.js';
import type { MiNote } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { Redis } from 'ioredis';
import type { ActorEmojiCache } from '../actor-emoji-cache.js';
import type { NoteMediaOptions } from './note-files.js';

export function prepareJoinedNotePage(rows: readonly MiNote[], manager: EntityManager, redis: Redis, options: NoteMediaOptions, actorEmojis?: Pick<ActorEmojiCache, 'remote'>) {
	const roots = rows.map(note => noteFactsFromRow(note, options.createdAtFromId));
	const selected = new Map(roots.map(note => [note.id, note]));
	const absent = new Set<string>();
	for (const row of rows) {
		for (const [id, related] of [[row.replyId, row.reply], [row.renoteId, row.renote]] as const) {
			if (related) {
				selected.set(related.id, noteFactsFromRow(related, options.createdAtFromId));
			} else if (id) {
				absent.add(id);
			}
		}
	}
	const selectedUsers = [...new Map(rows.flatMap(row => [row.user, row.reply?.user, row.renote?.user].flatMap(user => user ? [[user.id, user] as const] : []))).values()];
	// packMany appends ID-loaded reference authors after joined root authors.
	const refreshUserIds = rows.flatMap(row => [row.replyUserId, row.renoteUserId].filter((id): id is string => id !== null));
	const reader = createNoteReader(manager, redis, options, actorEmojis, selectedUsers, refreshUserIds);
	return { roots, selected, reader: {
		readMaterials: reader.readMaterials,
		async readNotes(ids: readonly string[]) {
			const missing = ids.filter(id => !selected.has(id) && !absent.has(id));
			return [
				...ids.flatMap(id => selected.has(id) ? [selected.get(id)!] : []),
				...(missing.length ? await reader.readNotes(missing) : []),
			];
		},
	} };
}
