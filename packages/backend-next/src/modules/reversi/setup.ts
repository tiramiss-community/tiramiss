/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Game } from 'misskey-reversi';
import type { ReversiRow } from './read.js';

export interface ReversiSetupPorts {
	get(id: string): Promise<ReversiRow | null>;
	cache(game: ReversiRow): void;
	bake(game: ReversiRow): Promise<ReversiRow>;
	remove(id: string): Promise<void>;
	pack(game: ReversiRow, now: number): Promise<unknown>;
	publish(id: string, type: string, body: unknown): void;
	turnTimer(id: string, seconds: number): void;
	schedule(callback: () => Promise<void>): void;
	now(): number;
	random(): number;
}

export function validReversiSetting(key: unknown, value: unknown): key is 'map' | 'bw' | 'isLlotheo' | 'canPutEverywhere' | 'loopedBoard' | 'timeLimitForEachTurn' {
	switch (key) {
		case 'map': return Array.isArray(value) && value.every(row => typeof row === 'string');
		case 'bw': return typeof value === 'string' && ['random', '1', '2'].includes(value);
		case 'isLlotheo': case 'canPutEverywhere': case 'loopedBoard': return typeof value === 'boolean';
		case 'timeLimitForEachTurn': return typeof value === 'number' && value >= 0;
		default: return false;
	}
}

export function createReversiSetup(ports: ReversiSetupPorts) {
	async function get(id: string) {
		const game = await ports.get(id);
		if (!game) {
			throw Error('game not found');
		}
		return game;
	}

	const participant = (game: ReversiRow, userId: string) => game.user1Id === userId || game.user2Id === userId;

	async function start(game: ReversiRow) {
		const black = game.bw === 'random' ? (ports.random() > 0.5 ? 1 : 2) : parseInt(game.bw, 10);
		const engine = new Game(game.map, { isLlotheo: game.isLlotheo, canPutEverywhere: game.canPutEverywhere, loopedBoard: game.loopedBoard });
		const now = ports.now();
		let updated = await ports.bake({ ...game, startedAt: new Date(now), isStarted: true, black, crc32: engine.calcCrc32().toString() });
		ports.cache(updated);
		if (engine.isEnded) {
			const winnerId = engine.winner == null ? null : engine.winner === (black === 1) ? game.user1Id : game.user2Id;
			updated = await ports.bake({ ...updated, isEnded: true, endedAt: new Date(ports.now()), winnerId, surrenderedUserId: null, timeoutUserId: null });
			ports.cache(updated);
			ports.publish(game.id, 'ended', { winnerId, game: await ports.pack(updated, now) });
			return;
		}
		ports.turnTimer(game.id, updated.timeLimitForEachTurn);
		ports.publish(game.id, 'started', { game: await ports.pack(updated, now) });
	}

	return {
		async ready(id: string, userId: string, ready: boolean) {
			const game = await get(id);
			if (game.isStarted || !participant(game, userId)) {
				return;
			}
			const updated = { ...game, [game.user1Id === userId ? 'user1Ready' : 'user2Ready']: ready };
			ports.cache(updated);
			ports.publish(id, 'changeReadyStates', { user1: updated.user1Ready, user2: updated.user2Ready });
			if (ready && updated.user1Ready && updated.user2Ready) {
				ports.schedule(async () => {
					const fresh = await ports.get(id);
					if (fresh && !fresh.isStarted && !fresh.isEnded && fresh.user1Ready && fresh.user2Ready) {
						await start(fresh);
					}
				});
			}
		},
		async updateSettings(id: string, userId: string, key: unknown, value: unknown) {
			if (!validReversiSetting(key, value)) {
				return;
			}
			const game = await get(id);
			if (game.isStarted || !participant(game, userId) || (game.user1Id === userId ? game.user1Ready : game.user2Ready)) {
				return;
			}
			ports.cache({ ...game, [key]: value });
			ports.publish(id, 'updateSettings', { userId, key, value });
		},
		async cancel(id: string, userId: string) {
			const game = await get(id);
			if (game.isStarted || !participant(game, userId)) {
				return;
			}
			await ports.remove(id);
			ports.publish(id, 'canceled', { userId });
		},
	};
}
