/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiClip, MiClipFavorite, MiClipNote, MiEmoji, MiUser } from 'backend-upstream/entities';
import { In } from 'typeorm';
import { createHostRules } from '../../modules/federation/public.js';
import { readMeta } from './meta.js';
import { readNoteAuthors } from './note-authors.js';
import type { DataSource } from 'typeorm';
import type { ClipMaterial, ClipPorts, ClipRow } from '../../modules/clip/public.js';
import type { DriveFileMediaOptions } from '../../modules/drive/files-public.js';

export function createClipManagementStore(source: DataSource, media: DriveFileMediaOptions) {
	const manager = source.manager;
	const clips = manager.getRepository(MiClip);
	const favorites = manager.getRepository(MiClipFavorite);
	const memberships = manager.getRepository(MiClipNote);
	const users = manager.getRepository(MiUser);
	const rules = createHostRules(new URL(media.url).host);

	async function loadOwners(owners: MiUser[], viewerId: string | null) {
		const meta = await readMeta(manager);
		const conditions = owners.flatMap(owner => owner.emojis.flatMap(value => {
			const match = value.match(/^([-\w]+)(?:@([\w.-]+))?$/);
			if (!match) {
				return [];
			}
			const host = rules.emojiHost(match[2], owner.host);
			return host === null ? [] : [{ host, name: match[1] }];
		}));
		const emojis = conditions.length ? await manager.getRepository(MiEmoji).findBy(conditions) : [];
		const emojiUrls = new Map(emojis.map(e => [`${e.name}@${e.host}`, e.publicUrl || e.originalUrl]));
		return readNoteAuthors(manager, owners.map(user => user.id), viewerId, meta, media, Date.now(), emojiUrls, true, owners);
	}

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
			// ClipEntityService.pack loads UserLite without the clip viewer.
			const authors = await loadOwners([await users.findOneByOrFail({ id: row.userId })], null);
			return {
				user: authors.get(row.userId)!.view, favoritedCount: await favorites.countBy({ clipId: row.id }),
				...(viewerId === null ? {} : { isFavorited: await favorites.existsBy({ clipId: row.id, userId: viewerId }) }),
				...(viewerId === row.userId ? { notesCount: await memberships.countBy({ clipId: row.id }) } : {}),
			};
		},
		async loadMany(rows: readonly ClipRow[], viewerId: string | null): Promise<ReadonlyMap<string, ClipMaterial>> {
			const ids = rows.map(row => row.id);
			const ownedIds = rows.filter(row => row.userId === viewerId).map(row => row.id);
			const owners = await loadOwners(await users.findBy({ id: In(rows.map(row => row.userId)) }), viewerId);
			const favoriteCounts = new Map((await favorites.createQueryBuilder('favorite')
				.select('favorite.clipId', 'clipId').addSelect('COUNT(*)', 'count')
				.where({ clipId: In(ids) }).groupBy('favorite.clipId')
				.getRawMany<{ clipId: string; count: string }>()).map(row => [row.clipId, Number(row.count)]));
			const favorited = new Set(viewerId === null ? [] : (await favorites.findBy({ clipId: In(ids), userId: viewerId })).map(row => row.clipId));
			const noteCounts = new Map(ownedIds.length === 0 ? [] : (await memberships.createQueryBuilder('membership')
				.select('membership.clipId', 'clipId').addSelect('COUNT(*)', 'count')
				.where({ clipId: In(ownedIds) }).groupBy('membership.clipId')
				.getRawMany<{ clipId: string; count: string }>()).map(row => [row.clipId, Number(row.count)]));
			return new Map(rows.map(row => [row.id, {
				user: owners.get(row.userId)!.view,
				favoritedCount: favoriteCounts.get(row.id) ?? 0,
				...(viewerId === null ? {} : { isFavorited: favorited.has(row.id) }),
				...(viewerId === row.userId ? { notesCount: noteCounts.get(row.id) ?? 0 } : {}),
			}]));
		},
	} satisfies Pick<ClipPorts, 'count' | 'find' | 'insert' | 'update' | 'delete' | 'load'> & {
		loadMany(rows: readonly ClipRow[], viewerId: string | null): Promise<ReadonlyMap<string, ClipMaterial>>;
	};
}
