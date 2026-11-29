/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Brackets, In } from 'typeorm';
import { MiReversiGame, MiUser, MiEmoji } from 'backend-upstream/entities';
import { readMeta } from './meta.js';
import { createHostRules } from '../../modules/federation/public.js';
import { readNoteAuthors } from './note-authors.js';
import type { EntityManager } from 'typeorm';
import type { Redis } from 'ioredis';
import type { ReversiReadPorts } from '../../modules/reversi/read.js';
export function createReversiStore(manager: EntityManager, redis: Pick<Redis, 'get' | 'setex'>,
	options: { url: string; createdAtFromId(id: string): number; idFromDate(date: number): string; cacheFailed(error: unknown, gameId: string): void }) {
	const games = manager.getRepository(MiReversiGame);
	const pending = new Set<Promise<unknown>>();

	async function materials(rows: readonly MiReversiGame[], now: number) {
		if (!rows.length) {
			return [];
		}
		const ids = [...new Set(rows.flatMap(game => [game.user1Id, game.user2Id]))];
		const selected = rows.flatMap(game => [game.user1, game.user2]).filter((user): user is MiUser => user != null);
		const known = new Set(selected.map(user => user.id));
		const missing = ids.filter(id => !known.has(id));
		const users = [...selected, ...(missing.length ? await manager.getRepository(MiUser).findBy({ id: In(missing) }) : [])];
		const meta = await readMeta(manager);
		const rules = createHostRules(new URL(options.url).host);
		const namesByHost = new Map<string, Set<string>>();
		for (const user of users) {
			for (const value of user.emojis) {
				const match = value.match(/^([-\w]+)(?:@([\w.-]+))?$/);
				if (!match) {
					continue;
				}
				const host = rules.emojiHost(match[2], user.host);
				if (host === null) {
					continue;
				}
				const names = namesByHost.get(host) ?? new Set<string>();
				names.add(match[1]);
				namesByHost.set(host, names);
			}
		}
		const conditions = [...namesByHost].map(([host, names]) => ({ host, name: In([...names]) }));
		const emojis = conditions.length ? await manager.getRepository(MiEmoji).findBy(conditions) : [];
		const urls = new Map(emojis.map(emoji => [`${emoji.name}@${emoji.host}`, emoji.publicUrl || emoji.originalUrl]));
		const authors = await readNoteAuthors(manager, ids, null, meta, options, now, urls, true, users);
		return rows.map(game => ({ game, user1: authors.get(game.user1Id)!.view, user2: authors.get(game.user2Id)!.view }));
	}

	const ports: ReversiReadPorts = {
		createdAtFromId: options.createdAtFromId, idFromDate: options.idFromDate,
		load: (rows, now) => materials(rows as readonly MiReversiGame[], now),
		async list(plan, limit, userId) {
			const query = games.createQueryBuilder('game').innerJoinAndSelect('game.user1', 'user1').innerJoinAndSelect('game.user2', 'user2').orderBy('game.id', plan.order);
			if (plan.sinceId) {
				query.andWhere('game.id > :sinceId', { sinceId: plan.sinceId });
			}
			if (plan.untilId) {
				query.andWhere('game.id < :untilId', { untilId: plan.untilId });
			}
			if (userId) {
				query.andWhere(new Brackets(qb => qb.where('game.user1Id = :userId', { userId }).orWhere('game.user2Id = :userId', { userId })));
			} else {
				query.andWhere('game.isStarted = TRUE');
			}
			return query.take(limit).getMany();
		},
		async get(id) {
			const cached = await redis.get(`reversi:game:cache:${id}`);
			let game: MiReversiGame | null;
			if (cached !== null) {
				game = JSON.parse(cached) as MiReversiGame;
				game.startedAt = game.startedAt != null ? new Date(game.startedAt) : null;
				game.endedAt = game.endedAt != null ? new Date(game.endedAt) : null;
				for (const user of [game.user1, game.user2]) {
					if (user) {
						user.avatar = null; user.banner = null;
						for (const key of ['updatedAt', 'lastActiveDate', 'lastFetchedAt', 'movedAt'] as const) {
							user[key] = user[key] != null ? new Date(user[key]) : null;
						}
					}
				}
			} else {
				game = await games.findOne({ where: { id }, relations: { user1: true, user2: true } });
				if (!game) {
					return null;
				}
				const write = redis.setex(`reversi:game:cache:${id}`, 3600, JSON.stringify(game)).catch(error => {
					try {
						options.cacheFailed(error, id);
					} catch {
						// A failed diagnostic must not reject accepted background work.
					}
				});
				pending.add(write);
				void write.finally(() => pending.delete(write));
			}
			return game;
		},
	};
	return {
		ports,
		async idle() {
			await Promise.all([...pending]);
		},
	};
}
