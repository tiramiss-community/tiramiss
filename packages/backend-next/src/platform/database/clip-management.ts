/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiClip, MiClipFavorite, MiClipNote, MiEmoji, MiUser } from 'backend-upstream/entities';
import { createHostRules } from '../../modules/federation/public.js';
import { readMeta } from './meta.js';
import { readNoteAuthors } from './note-authors.js';
import type { DataSource } from 'typeorm';
import type { ClipPorts } from '../../modules/clip/public.js';
import type { DriveFileMediaOptions } from '../../modules/drive/files-public.js';

export function createClipManagementStore(source: DataSource, media: DriveFileMediaOptions): Pick<ClipPorts, 'count' | 'find' | 'insert' | 'update' | 'delete' | 'load'> {
	const manager = source.manager;
	const clips = manager.getRepository(MiClip);
	const favorites = manager.getRepository(MiClipFavorite);
	return {
		count: userId => clips.countBy({ userId }),
		find: (id, userId) => clips.findOneBy({ id, ...(userId === undefined ? {} : { userId }) }),
		async insert(row) {
			await clips.insert(row);
			return clips.findOneByOrFail({ id: row.id });
		},
		async update(id, change) {
			await clips.update(id, change);
		},
		async delete(id) {
			await clips.delete(id);
		},
		async load(row, viewerId) {
			const meta = await readMeta(manager);
			const owner = await manager.getRepository(MiUser).findOneByOrFail({ id: row.userId });
			const rules = createHostRules(new URL(media.url).host);
			const conditions = owner.emojis.flatMap(value => {
				const match = value.match(/^([-\w]+)(?:@([\w.-]+))?$/);
				if (!match) {
					return [];
				}
				const host = rules.emojiHost(match[2], owner.host);
				return host === null ? [] : [{ host, name: match[1] }];
			});
			const emojis = conditions.length ? await manager.getRepository(MiEmoji).findBy(conditions) : [];
			const emojiUrls = new Map(emojis.map(e => [`${e.name}@${e.host}`, e.publicUrl || e.originalUrl]));
			// ClipEntityService.pack loads UserLite without the clip viewer.
			const authors = await readNoteAuthors(manager, [owner.id], null, meta, media, Date.now(), emojiUrls, true, [owner]);
			const user = authors.get(owner.id)!.view;
			return {
				user, favoritedCount: await favorites.countBy({ clipId: row.id }),
				...(viewerId === null ? {} : { isFavorited: await favorites.existsBy({ clipId: row.id, userId: viewerId }) }),
				...(viewerId === row.userId ? { notesCount: await manager.getRepository(MiClipNote).countBy({ clipId: row.id }) } : {}),
			};
		},
	};
}
