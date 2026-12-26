/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
export interface BubbleGameInput {
	score: number;
	seed: string;
	logs: number[][];
	gameMode: string;
	gameVersion: number;
}
export interface BubbleGameRow extends BubbleGameInput {
	id: string;
	userId: string;
	seededAt: Date;
	isVerified: false;
}
export interface BubbleGamePorts {
	readActor(id: string, now: number): Promise<AccessFacts & { rateLimitFactor: number }>;
	limit(id: string, factor: number): Promise<void>;
	insert(row: BubbleGameRow): Promise<void>;
	ranking(gameMode: string, after: Date, now: number): Promise<{ id: string; score: number; user: Record<string, unknown> }[]>;
	newId(now: number): string;
}
export class InvalidBubbleGameSeed extends Error {
	readonly code = 'INVALID_SEED';
	readonly id = 'eb627bc7-574b-4a52-a860-3c3eae772b88';
	constructor() {
		super('Provided seed is invalid.');
	}
}
const registerInput = compileInput<BubbleGameInput>({
	type: 'object', properties: {
		score: { type: 'integer', minimum: 0 }, seed: { type: 'string', minLength: 1, maxLength: 1024 },
		logs: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
		gameMode: { type: 'string' }, gameVersion: { type: 'integer' },
	}, required: ['score', 'seed', 'logs', 'gameMode', 'gameVersion'],
});
const rankingInput = compileInput<{ gameMode: string }>({ type: 'object', properties: { gameMode: { type: 'string' } }, required: ['gameMode'] });
export function createBubbleGame(ports: BubbleGamePorts) {
	return {
		async register(access: AccessRequest, raw: unknown, clock: () => number): Promise<void> {
			const actor = requireCredential(access.credential);
			const facts = await ports.readActor(actor.userId, clock());
			await ports.limit(actor.userId, facts.rateLimitFactor);
			access.authorizeFacts(facts);
			const ps = registerInput(raw);
			const now = clock();
			const seededAt = new Date(parseInt(ps.seed, 10));
			if (seededAt.getTime() > now || seededAt.getTime() < now - 18000000) {
				throw new InvalidBubbleGameSeed();
			}
			await ports.insert({ id: ports.newId(now), userId: actor.userId, score: ps.score, seed: ps.seed, logs: ps.logs, gameMode: ps.gameMode, gameVersion: ps.gameVersion, seededAt, isVerified: false });
		},
		async ranking(raw: unknown, now: number) {
			const ps = rankingInput(raw);
			return ports.ranking(ps.gameMode, new Date(now - 604800000), now);
		},
	};
}
