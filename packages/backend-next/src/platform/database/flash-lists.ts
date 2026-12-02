/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiFlash, MiFlashLike } from 'backend-upstream/entities';
import { Brackets } from 'typeorm';
import { planPagination } from '../../modules/shared/pagination.js';
import type { EntityManager, ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import type { FlashListPorts } from '../../modules/flash/lists-public.js';
export function createFlashListStore(manager: EntityManager, idFromDate: (date: number) => string): Pick<FlashListPorts, 'list' | 'findLike' | 'insertLike' | 'deleteLike'> & { changeCount(id: string, amount: 1 | -1): Promise<void> } {
	const flashes = manager.getRepository(MiFlash);
	const likes = manager.getRepository(MiFlashLike);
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
				return (await query.limit(input.limit).getMany()).map(like => ({ row: like.flash!, likeId: like.id }));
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
			return (await query.getMany()).map(row => ({ row }));
		},
		findLike: (flashId, userId) => likes.findOneBy({ flashId, userId }),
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
