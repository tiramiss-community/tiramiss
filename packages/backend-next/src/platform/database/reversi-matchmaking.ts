/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Brackets, In } from 'typeorm';
import { MiReversiGame, MiUser, MiEmoji } from 'backend-upstream/entities';
import { createHostRules } from '../../modules/federation/public.js';
import { readNoteAuthors } from './note-authors.js';
import { readMeta } from './meta.js';
import type { EntityManager } from 'typeorm';
import type { Redis } from 'ioredis';
import type { MatchmakingPorts } from '../../modules/reversi/matchmaking.js';

export function createReversiMatchmakingStore(manager: EntityManager, redis: Redis,
	options: { newId(now: number): string; createdAtFromId(id: string): number; url: string; cacheFailed(error: unknown): void }) {
	const games = manager.getRepository(MiReversiGame);
	const users = manager.getRepository(MiUser);
	const pending = new Set<Promise<unknown>>();
	const ports: Pick<MatchmakingPorts, 'actor' | 'userExists' | 'recent' | 'create' | 'invitations' | 'waiting' | 'invite' | 'enqueue' | 'removeInvitation' | 'removeWaiting'> = {
		async actor(id) {
			const user = await users.findOneByOrFail({ id });
			return { isSuspended: user.isSuspended, isModerator: false, isAdministrator: false };
		},
		userExists: id => users.existsBy({ id }),
		recent(me, target, since) {
			const query = games.createQueryBuilder('game').leftJoinAndSelect('game.user1', 'user1').leftJoinAndSelect('game.user2', 'user2')
				.where('game.id > :since AND game.isStarted = FALSE', { since: options.newId(since) });
			query.andWhere(new Brackets(qb => {
				if (target) {
					qb.where('game.user1Id = :me AND game.user2Id = :target', { me, target }).orWhere('game.user1Id = :target AND game.user2Id = :me', { me, target });
				} else {
					qb.where('game.user1Id = :me', { me }).orWhere('game.user2Id = :me', { me });
				}
			}));
			return query.orderBy('game.id', 'DESC').getOne();
		},
		async create(parent, child, rules, now) {
			const id = options.newId(now);
			await games.insert({
				id, user1Id: parent, user2Id: child, user1Ready: false, user2Ready: false,
				isStarted: false, isEnded: false, logs: [], map: ['--------', '--------', '--------', '---wb---', '---bw---', '--------', '--------', '--------'],
				bw: 'random', isLlotheo: false, noIrregularRules: rules
			});
			const game = await games.findOneOrFail({ where: { id }, relations: { user1: true, user2: true } });
			const write = redis.setex(`reversi:game:cache:${id}`, 3600, JSON.stringify(game)).catch(error => {
				try {
					options.cacheFailed(error);
				} catch {
					// Diagnostics must not reject accepted cache work.
				}
			});
			pending.add(write);
			void write.finally(() => pending.delete(write));
			return game;
		},
		invitations: (me, since) => redis.zrange(`reversi:matchSpecific:${me}`, since, '+inf', 'BYSCORE'),
		waiting: () => redis.zrange('reversi:matchAny', 0, 2, 'REV'),
		async invite(target, me, now) {
			await redis.pipeline().zadd(`reversi:matchSpecific:${target}`, now, me).expire(`reversi:matchSpecific:${target}`, 120, 'NX').exec();
		},
		async enqueue(me, rules, now) {
			await redis.pipeline().zadd('reversi:matchAny', now, rules ? `${me}:noIrregularRules` : me).expire('reversi:matchAny', 15, 'NX').exec();
		},
		async removeInvitation(target, me) {
			await redis.zrem(`reversi:matchSpecific:${target}`, me);
		},
		async removeWaiting(members) {
			await redis.zrem('reversi:matchAny', ...members);
		},
	};
	return {
		ports, idle: () => Promise.all([...pending]),
		async users(ids: string[], viewerId: string, now: number) {
			if (!ids.length) {
				return [];
			}
			const selected = await users.findBy({ id: In(ids) });
			const rules = createHostRules(new URL(options.url).host);
			const conditions = selected.flatMap(user => user.emojis.flatMap(value => {
				const match = value.match(/^([-\w]+)(?:@([\w.-]+))?$/);
				const host = match ? rules.emojiHost(match[2], user.host) : null;
				return match && host !== null ? [{ host, name: match[1] }] : [];
			}));
			const emojis = conditions.length ? await manager.getRepository(MiEmoji).findBy(conditions) : [];
			const urls = new Map(emojis.map(emoji => [`${emoji.name}@${emoji.host}`, emoji.publicUrl || emoji.originalUrl]));
			const authors = await readNoteAuthors(manager, ids, viewerId, await readMeta(manager), options, now, urls, true, selected);
			return selected.map(user => authors.get(user.id)!.view);
		},
	};
}
