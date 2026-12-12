/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Brackets } from 'typeorm';
import { MiChannel, MiChannelFavorite, MiUser } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { ChannelCatalogPorts } from '../../modules/channel/catalog.js';
import type { PaginationPlan } from '../../modules/shared/pagination.js';

export function createChannelCatalogStore(manager: EntityManager): Omit<ChannelCatalogPorts, 'load' | 'idFromDate' | 'createdAtFromId'> {
	const channels = manager.getRepository(MiChannel);

	function activePage(page: PaginationPlan, limit: number) {
		const query = channels.createQueryBuilder('channel')
			.where('channel.isArchived = FALSE')
			.orderBy('channel.id', page.order)
			.limit(limit);
		if (page.sinceId) {
			query.andWhere('channel.id > :sinceId', { sinceId: page.sinceId });
		}
		if (page.untilId) {
			query.andWhere('channel.id < :untilId', { untilId: page.untilId });
		}
		return query;
	}

	return {
		async readActor(id) {
			const { isSuspended } = await manager.getRepository(MiUser).findOneOrFail({
				where: { id },
				select: { isSuspended: true },
			});
			return { isSuspended, isModerator: false, isAdministrator: false };
		},
		search(input, page, limit) {
			const query = activePage(page, limit);
			if (input.query !== '') {
				const pattern = '%' + input.query.replace(/[\\%_]/g, '\\$&') + '%';
				query.andWhere(new Brackets(filter => {
					filter.where('channel.name ILIKE :pattern', { pattern });
					if (input.type === 'nameAndDescription') {
						filter.orWhere('channel.description ILIKE :pattern', { pattern });
					}
				}));
			}
			return query.getMany();
		},
		owned(userId, page, limit) {
			return activePage(page, limit).andWhere('channel.userId = :userId', { userId }).getMany();
		},
		async favorites(userId) {
			const favorites = await manager.getRepository(MiChannelFavorite)
				.createQueryBuilder('favorite')
				.where('favorite.userId = :userId', { userId })
				.leftJoinAndSelect('favorite.channel', 'channel')
				.getMany();
			return favorites.map(favorite => favorite.channel);
		},
		featured() {
			return channels.createQueryBuilder('channel')
				.where('channel.lastNotedAt IS NOT NULL')
				.andWhere('channel.isArchived = FALSE')
				.orderBy('channel.lastNotedAt', 'DESC')
				.limit(10)
				.getMany();
		},
	};
}
