/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Serializer } from 'misskey-reversi';
import { compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { ReversiRow } from './read.js';

export interface ReversiPlayPorts {
	get(id: string): Promise<ReversiRow | null>;
	cache(game: ReversiRow): void;
	bake(game: ReversiRow): Promise<ReversiRow>;
	pack(game: ReversiRow, now: number): Promise<unknown>;
	publish(id: string, type: string, body: unknown): void;
	turnTimer(id: string, seconds: number, color: boolean): void;
	hasTurnTimer(id: string, color: boolean): Promise<boolean>;
	now(): number;
}

export class ReversiSurrenderError extends Error {
	constructor(readonly code: 'NO_SUCH_GAME' | 'ALREADY_ENDED' | 'ACCESS_DENIED') {
		super({ NO_SUCH_GAME: 'No such game.', ALREADY_ENDED: 'That game has already ended.', ACCESS_DENIED: 'Access denied.' }[code]);
	}
	get id() {
		return { NO_SUCH_GAME: 'ace0b11f-e0a6-4076-a30d-e8284c81b2df', ALREADY_ENDED: '6c2ad4a6-cbf1-4a5b-b187-b772826cfc6d', ACCESS_DENIED: '6e04164b-a992-4c93-8489-2123069973e1' }[this.code];
	}
}

const surrenderInput = compileInput<{ gameId: string }>({ type: 'object', properties: { gameId: { type: 'string', format: 'misskey:id' } }, required: ['gameId'] });
const participant = (game: ReversiRow, userId: string) => game.user1Id === userId || game.user2Id === userId;
const restore = (game: ReversiRow) => Serializer.restoreGame(game);

export function createReversiPlay(ports: ReversiPlayPorts) {
	async function get(id: string) {
		const game = await ports.get(id);
		if (!game) {
			throw Error('game not found');
		}
		return game;
	}

	async function end(game: ReversiRow, winnerId: string | null, reason: 'surrender' | 'timeout' | null) {
		const now = ports.now();
		const loser = winnerId === game.user1Id ? game.user2Id : game.user1Id;
		const updated = await ports.bake({ ...game, isEnded: true, endedAt: new Date(now), winnerId,
			surrenderedUserId: reason === 'surrender' ? loser : null, timeoutUserId: reason === 'timeout' ? loser : null });
		ports.cache(updated);
		ports.publish(game.id, 'ended', { winnerId, game: await ports.pack(updated, now) });
	}

	return {
		async putStone(id: string, userId: string, pos: number, operationId: string | null) {
			const game = await get(id);
			if (!game.isStarted || game.isEnded || !participant(game, userId)) {
				return;
			}
			const color = (game.user1Id === userId && game.black === 1) || (game.user2Id === userId && game.black === 2);
			const engine = restore(game);
			if (engine.turn !== color || !engine.canPut(color, pos)) {
				return;
			}
			engine.putStone(pos);
			const logs = Serializer.deserializeLogs(game.logs);
			const log = { time: ports.now(), player: color, operation: 'put', pos } as const;
			logs.push(log);
			const updated = { ...game, logs: Serializer.serializeLogs(logs), crc32: engine.calcCrc32().toString() };
			ports.cache(updated);
			ports.publish(id, 'log', { ...log, id: operationId ?? null });
			if (engine.isEnded) {
				const winnerId = engine.winner == null ? null : engine.winner === (game.black === 1) ? game.user1Id : game.user2Id;
				await end(updated, winnerId, null);
			} else {
				ports.turnTimer(id, updated.timeLimitForEachTurn, engine.turn!);
			}
		},
		async claimTimeIsUp(id: string) {
			const game = await get(id);
			if (game.isEnded) {
				return;
			}
			const engine = restore(game);
			if (engine.turn == null || await ports.hasTurnTimer(id, engine.turn)) {
				return;
			}
			const winnerId = engine.turn === (game.black === 1) ? game.user2Id : game.user1Id;
			await end(game, winnerId, 'timeout');
		},
		async surrender(access: AccessRequest, value: unknown, actor: (id: string) => Promise<AccessFacts>) {
			const userId = requireCredential(access.credential).userId;
			access.authorizeFacts(await actor(userId));
			const { gameId } = surrenderInput(value);
			const game = await ports.get(gameId);
			if (!game) {
				throw new ReversiSurrenderError('NO_SUCH_GAME');
			}
			if (game.isEnded) {
				throw new ReversiSurrenderError('ALREADY_ENDED');
			}
			if (!participant(game, userId)) {
				throw new ReversiSurrenderError('ACCESS_DENIED');
			}
			// The pinned endpoint checks first, then the service re-reads before applying surrender.
			const fresh = await get(gameId);
			if (fresh.isEnded || !participant(fresh, userId)) {
				return;
			}
			await end(fresh, fresh.user1Id === userId ? fresh.user2Id : fresh.user1Id, 'surrender');
		},
	};
}
