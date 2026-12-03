/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { deleteOutdatedReversiGames } from './reversi-cleanup.js';
import { MiReversiGame } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { Redis } from 'ioredis';
import type { ReversiRow } from '../../modules/reversi/read.js';

export function createReversiSetupStore(manager: EntityManager, redis: Redis, options: { newId(now: number): string; background(work: Promise<unknown>): void }) {
	const games = manager.getRepository(MiReversiGame);
	return {
		cache(game: ReversiRow) {
			options.background(redis.setex(`reversi:game:cache:${game.id}`, 3600, JSON.stringify(game)));
		},
		async bake(game: ReversiRow): Promise<ReversiRow> {
			const { startedAt, endedAt, user1Ready, user2Ready, black, isStarted, isEnded, winnerId, surrenderedUserId, timeoutUserId,
				isLlotheo, canPutEverywhere, loopedBoard, timeLimitForEachTurn, logs, map, bw, crc32, noIrregularRules } = game;
			const result = await games.createQueryBuilder().update().set({ startedAt, endedAt, user1Ready, user2Ready, black, isStarted, isEnded, winnerId,
				surrenderedUserId, timeoutUserId, isLlotheo, canPutEverywhere, loopedBoard, timeLimitForEachTurn, logs, map, bw, crc32, noIrregularRules })
				.where('id = :id', { id: game.id }).returning('*').execute();
			if (!result.raw[0]) {
				throw Error('game not found');
			}
			return { ...game, ...result.raw[0] };
		},
		async remove(id: string) {
			await games.delete(id);
			options.background(redis.del(`reversi:game:cache:${id}`));
		},
		turnTimer(id: string, seconds: number) {
			options.background(redis.setex(`reversi:game:turnTimer:${id}:1`, seconds, ''));
		},
		async cleanOutdatedGames(now: number) {
			await deleteOutdatedReversiGames(manager, options.newId(now - 600000));
		},
	};
}
