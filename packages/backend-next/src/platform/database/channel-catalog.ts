/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Any, Brackets, EntityNotFoundError } from 'typeorm';
import { MiChannel, MiChannelFavorite, MiChannelFollowing, MiChannelMuting, MiDriveFile, MiNote, MiUser } from 'backend-upstream/entities';
import { publicFileUrl } from '../../modules/drive/public.js';
import { readMeta } from './meta.js';
import type { EntityManager } from 'typeorm';
import type { ChannelCatalogPorts } from '../../modules/channel/catalog.js';
import type { DriveFileMediaOptions } from '../../modules/drive/files-public.js';
import type { PaginationPlan } from '../../modules/shared/pagination.js';

export function createChannelCatalogStore(
	manager: EntityManager,
	media: DriveFileMediaOptions,
): Omit<ChannelCatalogPorts, 'idFromDate' | 'createdAtFromId'> {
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

	async function loadBanners(ids: string[]) {
		if (ids.length === 0) {
			return new Map<string, string>();
		}
		const files = await manager.getRepository(MiDriveFile).find({
			where: { id: Any(ids) },
			select: {
				id: true,
				uri: true,
				userHost: true,
				isLink: true,
				webpublicAccessKey: true,
				webpublicUrl: true,
				url: true,
			},
		});
		const found = new Set(files.map(file => file.id));
		const missing = ids.find(id => !found.has(id));
		if (missing !== undefined) {
			throw new EntityNotFoundError(MiDriveFile, { id: missing });
		}
		const { proxyRemoteFiles } = await readMeta(manager);
		return new Map(files.map(file => [file.id, publicFileUrl(file, proxyRemoteFiles, media)]));
	}

	async function loadViewerRelations(viewerId: string, ids: string[]) {
		const channelIds = Any(ids);
		const [following, favorites, muting] = await Promise.all([
			manager.getRepository(MiChannelFollowing).find({
				where: { followerId: viewerId, followeeId: channelIds },
				select: { followeeId: true },
			}),
			manager.getRepository(MiChannelFavorite).find({
				where: { userId: viewerId, channelId: channelIds },
				select: { channelId: true },
			}),
			manager.getRepository(MiChannelMuting).find({
				where: { userId: viewerId, channelId: channelIds },
				select: { channelId: true },
			}),
		]);
		return {
			following: new Set(following.map(row => row.followeeId)),
			favorites: new Set(favorites.map(row => row.channelId)),
			muting: new Set(muting.map(row => row.channelId)),
		};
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
		async loadMany(rows, viewerId) {
			if (rows.length === 0) {
				return [];
			}
			const bannerIds = [...new Set(rows.flatMap(row => row.bannerId ? [row.bannerId] : []))];
			const banners = await loadBanners(bannerIds);
			// Favorites are unbounded, so each ID set uses a single PostgreSQL array parameter.
			const relations = viewerId ? await loadViewerRelations(viewerId, rows.map(row => row.id)) : undefined;
			const pinIds = [...new Set(rows.flatMap(row => row.pinnedNoteIds))];
			if (pinIds.length > 0) {
				// The source packer resolves pinned Notes even for compact results.
				await manager.getRepository(MiNote).find({
					where: { id: Any(pinIds) },
					select: { id: true },
				});
			}

			return rows.map(row => ({
				row,
				materials: {
					bannerUrl: row.bannerId ? banners.get(row.bannerId) ?? null : null,
					...(relations ? {
						viewer: {
							isFollowing: relations.following.has(row.id),
							isFavorited: relations.favorites.has(row.id),
							isMuting: relations.muting.has(row.id),
						},
					} : {}),
				},
			}));
		},
	};
}
