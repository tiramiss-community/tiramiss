/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiAntenna, MiChannelMuting, MiFollowing, MiNote } from 'backend-upstream/entities';
import { Brackets, IsNull, MoreThan } from 'typeorm';
import { prepareJoinedNotePage } from './joined-note-page.js';
import { applyBaseNoteFilters } from './note-query-filters.js';
import type { NoteMediaOptions } from './note-files.js';
import type { ActorEmojiCache } from '../actor-emoji-cache.js';
import type { AntennaReadPorts } from '../../modules/antenna/read.js';
import type { EntityManager } from 'typeorm';
import type { Redis } from 'ioredis';

export function createAntennaReadStore(manager: EntityManager, redis: Redis, options: NoteMediaOptions, blockedHosts: () => Promise<readonly string[]>, actorEmojis?: Pick<ActorEmojiCache, 'remote'>): Pick<AntennaReadPorts, 'isOwned' | 'readPage'> {
	return {
		isOwned: (id, userId) => manager.getRepository(MiAntenna).existsBy({ id, userId }),
		async readPage(ids, viewerId, now) {
			const mutedChannels = (await manager.getRepository(MiChannelMuting).find({
				where: [{ userId: viewerId, expiresAt: IsNull() }, { userId: viewerId, expiresAt: MoreThan(new Date(now)) }],
				select: { channelId: true },
			})).map(row => row.channelId);
			const following = manager.getRepository(MiFollowing).createQueryBuilder('following')
				.select('following.followeeId').where('following.followerId = :viewerId');
			const query = manager.getRepository(MiNote).createQueryBuilder('note')
				.innerJoinAndSelect('note.user', 'author')
				.leftJoinAndSelect('note.reply', 'reply')
				.leftJoinAndSelect('note.renote', 'renote')
				.leftJoinAndSelect('reply.user', 'replyAuthor')
				.leftJoinAndSelect('renote.user', 'renoteAuthor')
				.where('note.id IN (:...ids)', { ids })
				.andWhere(new Brackets(qb => qb.where("note.visibility IN ('public', 'home')")
					.orWhere('note.userId = :viewerId')
					.orWhere(':viewers <@ note.visibleUserIds')
					.orWhere(':viewers <@ note.mentions')
					.orWhere(`note.visibility = 'followers' AND (note.replyUserId = :viewerId OR note.userId IN (${following.getQuery()}))`)))
				.setParameters({ viewerId, viewers: [viewerId] });

			if (mutedChannels.length > 0) {
				for (const column of ['channelId', 'renoteChannelId']) {
					query.andWhere(new Brackets(qb => qb.where(`note.${column} IS NULL`)
						.orWhere(`note.${column} NOT IN (:...mutedChannels)`, { mutedChannels })));
				}
			}
			applyBaseNoteFilters(query, manager, await blockedHosts(), viewerId);

			const rows = await query.getMany();
			const { roots, selected, reader } = prepareJoinedNotePage(rows, manager, redis, options, actorEmojis);
			return {
				roots: roots.map((note, index) => ({
					note,
					hasJoinedReply: rows[index].reply != null,
					joinedRenote: selected.get(rows[index].renote?.id ?? '') ?? null,
				})),
				reader,
			};
		},
	};
}

export function markAntennaUsed(manager: EntityManager, antennaId: string, userId: string, now: number): Promise<MiAntenna | undefined> {
	return manager.transaction(async transaction => {
		const antennas = transaction.getRepository(MiAntenna);
		const row = await antennas.findOne({ where: { id: antennaId, userId }, lock: { mode: 'pessimistic_write' } });
		if (row === null) {
			return;
		}
		const lastUsedAt = new Date(Math.max(now, row.lastUsedAt.getTime()));
		await antennas.update({ id: antennaId, userId }, { isActive: true, lastUsedAt });
		if (!row.isActive) {
			return { ...row, isActive: true, lastUsedAt };
		}
	});
}
