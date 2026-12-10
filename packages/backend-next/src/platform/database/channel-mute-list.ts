/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Brackets, In } from 'typeorm';
import { MiChannel, MiChannelFavorite, MiChannelFollowing, MiChannelMuting, MiDriveFile, MiNote } from 'backend-upstream/entities';
import { publicFileUrl } from '../../modules/drive/public.js';
import { readMeta } from './meta.js';
import type { EntityManager } from 'typeorm';
import type { ChannelRow, ChannelMaterials } from '../../modules/channel/public.js';
import type { DriveFileMediaOptions } from '../../modules/drive/files-public.js';

export function createChannelMuteListStore(manager: EntityManager, media: DriveFileMediaOptions) {
	return {
		list: (userId: string, now: number): Promise<ChannelRow[]> => manager.getRepository(MiChannel)
			.createQueryBuilder('channel')
			.innerJoin('channel_muting', 'channel_muting', 'channel_muting.channelId = channel.id')
			.where('channel_muting.userId = :userId', { userId })
			.andWhere(new Brackets(query => {
				query.where('channel_muting.expiresAt IS NULL').orWhere('channel_muting.expiresAt > :now', { now: new Date(now) });
			}))
			.getMany(),
		async load(rows: ChannelRow[], userId: string): Promise<Map<string, ChannelMaterials>> {
			const ids = rows.map(row => row.id);
			const files = manager.getRepository(MiDriveFile);
			const banners = new Map((await files.findBy({ id: In(rows.flatMap(row => row.bannerId ? [row.bannerId] : [])) })).map(file => [file.id, file]));
			const following = new Set((await manager.getRepository(MiChannelFollowing).findBy({ followerId: userId, followeeId: In(ids) })).map(row => row.followeeId));
			const favorites = new Set((await manager.getRepository(MiChannelFavorite).findBy({ userId, channelId: In(ids) })).map(row => row.channelId));
			const muting = new Set((await manager.getRepository(MiChannelMuting).findBy({ userId, channelId: In(ids) })).map(row => row.channelId));
			// Source packMany reads these rows even when the response omits detailed pins.
			await manager.getRepository(MiNote).find({ where: { id: In(rows.flatMap(row => row.pinnedNoteIds)) } });
			const materials = new Map<string, ChannelMaterials>();
			let proxyRemoteFiles: boolean | undefined;
			for (const row of rows) {
				const banner = row.bannerId ? banners.get(row.bannerId) ?? await files.findOneByOrFail({ id: row.bannerId }) : null;
				if (banner && proxyRemoteFiles === undefined) {
					proxyRemoteFiles = (await readMeta(manager)).proxyRemoteFiles;
				}
				materials.set(row.id, {
					bannerUrl: banner ? publicFileUrl(banner, proxyRemoteFiles!, media) : null,
					viewer: { isFollowing: following.has(row.id), isFavorited: favorites.has(row.id), isMuting: muting.has(row.id) },
				});
			}
			return materials;
		},
	};
}
