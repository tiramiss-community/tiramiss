/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { In } from 'typeorm';
import { MiGalleryPost, MiGalleryLike, MiDriveFile, MiUser, MiEmoji } from 'backend-upstream/entities';
import { createHostRules } from '../../modules/federation/public.js';
import { evaluatePolicies, roleAccessFacts, selectApplicableRoles } from '../../modules/role/public.js';
import { readRoleAuthorizationFacts } from './role-authorization-facts.js';
import { readMeta } from './meta.js';
import { readNoteAuthors } from './note-authors.js';
import { driveStoredFile } from './drive-files.js';
import { renderDriveFile } from '../../modules/drive/files-public.js';
import { readFromPrimary } from './primary-read.js';
import type { DataSource } from 'typeorm';
import type { GalleryPorts, GalleryRow } from '../../modules/gallery/public.js';
import type { DriveFileMediaOptions } from '../../modules/drive/files-public.js';
export function createGalleryStore(source: DataSource, media: DriveFileMediaOptions): Omit<GalleryPorts, 'audit' | 'limit' | 'newId' | 'now'> {
	const manager = source.manager;
	const posts = manager.getRepository(MiGalleryPost);
	const row = (post: MiGalleryPost): GalleryRow => ({ id: post.id, userId: post.userId, updatedAt: post.updatedAt, title: post.title, description: post.description, fileIds: [...post.fileIds], tags: [...post.tags], isSensitive: post.isSensitive, likedCount: post.likedCount });
	return {
		createdAtFromId: media.createdAtFromId,
		async readActor(id, now) {
			const facts = await readRoleAuthorizationFacts(manager, id, media.createdAtFromId);
			const access = roleAccessFacts(id, facts, now);
			const user = await manager.getRepository(MiUser).findOneByOrFail({ id });
			return {
				isSuspended: access.isSuspended, movedToUri: user.movedToUri,
				get isModerator() {
					return access.isModerator;
				},
				get isAdministrator() {
					return access.isAdministrator;
				},
				get rateLimitFactor() {
					const roles = selectApplicableRoles(facts.roles, facts.assignments, facts.user, now);
					return evaluatePolicies({ userId: id, roles, basePolicies: facts.instance.basePolicies, uploadLimitBytes: 0 }).rateLimitFactor;
				},
			};
		},
		async find(id) {
			const gallery = await posts.findOneBy({ id });
			return gallery ? row(gallery) : null;
		},
		async ownedFiles(ids, userId) {
			const found = new Set((await manager.getRepository(MiDriveFile).findBy({ id: In(ids), userId })).map(file => file.id));
			return ids.filter(id => found.has(id));
		},
		async insert(value) {
			await posts.insert(value);
			return readFromPrimary(source, async primary => row(await primary.getRepository(MiGalleryPost).findOneByOrFail({ id: value.id })));
		},
		async update(id, userId, change) {
			await posts.update({ id, userId }, change);
		},
		async delete(id) {
			await posts.delete(id);
		},
		async ownerUsername(id) {
			return (await manager.getRepository(MiUser).findOneByOrFail({ id })).username;
		},
		async load(gallery, viewerId, now) {
			const meta = await readMeta(manager);
			const owner = await manager.getRepository(MiUser).findOneByOrFail({ id: gallery.userId });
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
			const authors = await readNoteAuthors(manager, [owner.id], viewerId, meta, media, now, emojiUrls, true, [owner]);
			const user = authors.get(owner.id)!.view;
			const found = new Map((await manager.getRepository(MiDriveFile).findBy({ id: In(gallery.fileIds) })).map(file => [file.id, file]));
			const files = gallery.fileIds.flatMap(id => {
 const file = found.get(id); return file ? [renderDriveFile(driveStoredFile(file), meta.proxyRemoteFiles, media)] : []; 
});
			return { user, files, ...(viewerId ? { isLiked: await manager.getRepository(MiGalleryLike).existsBy({ postId: gallery.id, userId: viewerId }) } : {}) };
		},
	};
}
