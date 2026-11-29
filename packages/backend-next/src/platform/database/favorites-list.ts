/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiNoteFavorite } from 'backend-upstream/entities';
import { createNoteReader, noteFactsFromRow } from './note-reader.js';
import type { EntityManager } from 'typeorm';
import type { Redis } from 'ioredis';
import type { ActorEmojiCache } from '../actor-emoji-cache.js';
import type { NoteMediaOptions } from './note-files.js';
import type { FavoriteListReader } from '../../modules/note-personal-state/list-favorites.js';

export function createFavoriteListReader(manager: EntityManager, redis: Redis, options: NoteMediaOptions, actorEmojis?: Pick<ActorEmojiCache, 'remote'>): FavoriteListReader {
	return { async readPage(userId, input, pagination) {
		const query = manager.getRepository(MiNoteFavorite).createQueryBuilder('favorite')
			.where('favorite.userId = :userId', { userId })
			.leftJoinAndSelect('favorite.note', 'note')
			.orderBy('favorite.id', pagination.order)
			.limit(input.limit);
		if (pagination.sinceId) {
			query.andWhere('favorite.id > :sinceId', { sinceId: pagination.sinceId });
		}
		if (pagination.untilId) {
			query.andWhere('favorite.id < :untilId', { untilId: pagination.untilId });
		}
		const favorites = await query.getMany();
		return {
			favorites: favorites.map(({ id, noteId }) => ({ id, noteId })),
			roots: favorites.flatMap(row => row.note ? [noteFactsFromRow(row.note, options.createdAtFromId)] : []),
			reader: createNoteReader(manager, redis, options, actorEmojis),
		};
	} };
}
