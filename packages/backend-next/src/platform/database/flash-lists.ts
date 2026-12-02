/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiFlash, MiFlashLike, MiUser, MiEmoji } from 'backend-upstream/entities';
import { Brackets, In } from 'typeorm';
import { createHostRules } from '../../modules/federation/public.js';
import { readMeta } from './meta.js';
import { readNoteAuthors } from './note-authors.js';
import type { DriveFileMediaOptions } from '../../modules/drive/files-public.js';
import { planPagination } from '../../modules/shared/pagination.js';
import type { EntityManager, ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import type { FlashRow } from '../../modules/flash/public.js';
import type { FlashListPorts } from '../../modules/flash/lists-public.js';
export function createFlashListStore(manager: EntityManager, idFromDate: (date: number) => string, media: DriveFileMediaOptions): Pick<FlashListPorts, 'list' | 'loadMany' | 'findLike' | 'insertLike' | 'deleteLike'> & { changeCount(id: string, amount: 1 | -1): Promise<void> } {
	const flashes = manager.getRepository(MiFlash);
	const likes = manager.getRepository(MiFlashLike);
	const toRow = (flash: MiFlash): FlashRow => ({ id: flash.id, userId: flash.userId, updatedAt: flash.updatedAt, title: flash.title, summary: flash.summary, script: flash.script, permissions: [...flash.permissions], likedCount: flash.likedCount, visibility: flash.visibility });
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
			const search = <T extends ObjectLiteral>(query: SelectQueryBuilder<T>, value: string) => {
				// Preserve the fixed source's shared parameter: each later word replaces the earlier value.
				for (const word of value.trim().split(' ')) {
					const key = 'search';
					const escaped = `%${word.replace(/[\\%_]/g, '\\$&')}%`;
					query.andWhere(new Brackets(q => q.orWhere(`flash.title ILIKE :${key}`, { [key]: escaped }).orWhere(`flash.summary ILIKE :${key}`, { [key]: escaped })));
				}
			};
			if (operation === 'my-likes') {
				const query = paginate(likes.createQueryBuilder('like')).andWhere('like.userId = :actorId', { actorId }).leftJoinAndSelect('like.flash', 'flash');
				if (input.search != null) {
					search(query, input.search);
				}
				return (await query.limit(input.limit).getMany()).map(like => ({ row: toRow(like.flash!), likeId: like.id }));
			}
			let query = flashes.createQueryBuilder('flash');
			if (operation === 'featured') {
				query.andWhere('flash.likedCount > 0').andWhere('flash.visibility = :visibility', { visibility: 'public' }).orderBy('flash.likedCount', 'DESC').addOrderBy('flash.updatedAt', 'DESC').addOrderBy('flash.id', 'DESC').skip(input.offset ?? 0).take(input.limit);
			} else {
				query = paginate(query).limit(input.limit);
				if (operation === 'my') {
					query.andWhere('flash.userId = :actorId', { actorId });
				} else {
					query.andWhere('flash.visibility = :visibility', { visibility: 'public' });
				}
				if (operation === 'users') {
					query.andWhere('flash.userId = :userId', { userId: input.userId });
				}
				if (operation === 'search') {
					search(query, input.query!);
				}
			}
			return (await query.getMany()).map(flash => ({ row: toRow(flash) }));
		},
		async loadMany(rows, viewerId, now) {
			const liked = new Set(viewerId ? (await likes.findBy({ userId: viewerId, flashId: In(rows.map(row => row.id)) })).map(like => like.flashId) : []);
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
			return new Map(rows.map(row => {
				const author = authors.get(row.userId);
				if (!author) {
					throw Error('Flash author missing');
				}
				return [row.id, { user: author.view, ...(viewerId ? { isLiked: liked.has(row.id) } : {}) }];
			}));
		},
		async findLike(flashId, userId) {
			const like = await likes.findOneBy({ flashId, userId });
			return like ? { id: like.id } : null;
		},
		async insertLike(id, flashId, userId) {
			await likes.insert({ id, flashId, userId });
		},
		async deleteLike(id) {
			await likes.delete(id);
		},
		async changeCount(id, amount) {
			await flashes.increment({ id }, 'likedCount', amount);
		},
	};
}
