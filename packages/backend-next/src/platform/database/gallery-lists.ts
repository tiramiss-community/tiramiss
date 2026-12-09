/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiGalleryLike, MiGalleryPost, MiUser, MiEmoji, MiDriveFile } from 'backend-upstream/entities';
import { In } from 'typeorm';
import { createHostRules } from '../../modules/federation/public.js';
import { renderDriveFile } from '../../modules/drive/files-public.js';
import { planPagination } from '../../modules/shared/pagination.js';
import { readMeta } from './meta.js';
import { readNoteAuthors } from './note-authors.js';
import { driveStoredFile } from './drive-files.js';
import type { DriveFileMediaOptions } from '../../modules/drive/files-public.js';
import type { EntityManager, ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import type { GalleryRow } from '../../modules/gallery/public.js';
import type { GalleryListPorts } from '../../modules/gallery/lists-public.js';
export function createGalleryListStore(manager: EntityManager, idFromDate: (date: number) => string, media: DriveFileMediaOptions): Pick<GalleryListPorts, 'list' | 'loadMany' | 'findLike' | 'insertLike' | 'deleteLike'> & { changeCount(id: string, amount: 1 | -1): Promise<void> } {
	const posts = manager.getRepository(MiGalleryPost);
	const likes = manager.getRepository(MiGalleryLike);
	const toRow = (post: MiGalleryPost): GalleryRow => ({ id: post.id, userId: post.userId, updatedAt: post.updatedAt, title: post.title, description: post.description, fileIds: [...post.fileIds], tags: [...post.tags], isSensitive: post.isSensitive, likedCount: post.likedCount });
	return {
		async list(operation, input, actorId) {
			const paginate = <T extends ObjectLiteral>(query: SelectQueryBuilder<T>) => {
				const plan = planPagination(input, idFromDate);
				query.orderBy(`${query.alias}.id`, plan.order);
				if (plan.sinceId) {
					query.andWhere(`${query.alias}.id > :sinceId`, { sinceId: plan.sinceId });
				}
				if (plan.untilId) {
					query.andWhere(`${query.alias}.id < :untilId`, { untilId: plan.untilId });
				}
				return query;
			};
			if (operation === 'likes') {
				const query = paginate(likes.createQueryBuilder('like')).andWhere('like.userId = :actorId', { actorId }).leftJoinAndSelect('like.post', 'post');
				return (await query.limit(input.limit).getMany()).map(like => ({ row: toRow(like.post!), likeId: like.id }));
			}
			let query = posts.createQueryBuilder('post');
			if (operation === 'featured') {
				// The source slices ranking IDs before fetching and leaves database order unspecified.
				query.where('post.id IN (:...postIds)', { postIds: input.postIds });
			} else if (operation === 'popular') {
				query.andWhere('post.likedCount > 0').orderBy('post.likedCount', 'DESC').limit(10);
			} else {
				query = paginate(query).limit(input.limit);
				if (operation === 'my') {
					query.andWhere('post.userId = :actorId', { actorId });
				}
				if (operation === 'users') {
					query.andWhere('post.userId = :userId', { userId: input.userId });
				}
				if (operation === 'posts') {
					query.innerJoinAndSelect('post.user', 'user');
				}
			}
			return (await query.getMany()).map(post => ({ row: toRow(post) }));
		},
		async loadMany(rows, viewerId, now) {
			const liked = new Set(viewerId ? (await likes.findBy({ userId: viewerId, postId: In(rows.map(row => row.id)) })).map(like => like.postId) : []);
			if (rows.length === 0) {
				return new Map();
			}
			const meta = await readMeta(manager);
			const userIds = [...new Set(rows.map(row => row.userId))];
			const owners = await manager.getRepository(MiUser).findBy({ id: In(userIds) });
			const rules = createHostRules(new URL(media.url).host);
			const conditions = owners.flatMap(owner => owner.emojis.flatMap(value => {
				const match = value.match(/^([-\w]+)(?:@([\w.-]+))?$/);
				if (!match) {
					return [];
				}
				const host = rules.emojiHost(match[2], owner.host);
				return host === null ? [] : [{ host, name: match[1] }];
			}));
			const uniqueConditions = [...new Map(conditions.map(value => [`${value.name}@${value.host}`, value])).values()];
			const emojis = uniqueConditions.length ? await manager.getRepository(MiEmoji).findBy(uniqueConditions) : [];
			const emojiUrls = new Map(emojis.map(emoji => [`${emoji.name}@${emoji.host}`, emoji.publicUrl || emoji.originalUrl]));
			const authors = await readNoteAuthors(manager, userIds, viewerId, meta, media, now, emojiUrls, true, owners);
			const storedFiles = await manager.getRepository(MiDriveFile).findBy({ id: In([...new Set(rows.flatMap(row => row.fileIds))]) });
			const fileMap = new Map(storedFiles.map(file => [file.id, renderDriveFile(driveStoredFile(file), meta.proxyRemoteFiles, media, { nullable: true })]));
			return new Map(rows.map(row => {
				const author = authors.get(row.userId);
				if (!author) {
					throw Error('Gallery author missing');
				}
				return [row.id, { user: author.view, files: row.fileIds.flatMap(id => {
					const file = fileMap.get(id); return file ? [file] : []; 
				}), ...(viewerId ? { isLiked: liked.has(row.id) } : {}) }];
			}));
		},
		async findLike(postId, userId) {
			const like = await likes.findOneBy({ postId, userId });
			return like ? { id: like.id } : null;
		},
		async insertLike(id, postId, userId) {
			await likes.insert({ id, postId, userId }); 
		},
		async deleteLike(id) {
			await likes.delete(id); 
		},
		async changeCount(id, amount) {
			await posts.increment({ id }, 'likedCount', amount); 
		},
	};
}
