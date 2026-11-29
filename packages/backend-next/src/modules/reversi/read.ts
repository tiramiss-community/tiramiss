/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput } from '../access/public.js';
import { planPagination } from '../shared/pagination.js';
import type { AccessRequest } from '../access/public.js';
import type { PaginationInput, PaginationPlan } from '../shared/pagination.js';
export interface ReversiRow {
	id: string; startedAt: Date | null; endedAt: Date | null;
	isStarted: boolean; isEnded: boolean; user1Id: string; user2Id: string;
	winnerId: string | null; surrenderedUserId: string | null; timeoutUserId: string | null;
	black: number | null; bw: string; isLlotheo: boolean; canPutEverywhere: boolean; loopedBoard: boolean;
	timeLimitForEachTurn: number; noIrregularRules: boolean; user1Ready: boolean; user2Ready: boolean;
	form1: unknown; form2: unknown; logs: number[][]; map: string[]; crc32: string | null;
}
export interface ReversiMaterials { game: ReversiRow; user1: Record<string, unknown>; user2: Record<string, unknown> }
export interface ReversiReadPorts {
	list(plan: PaginationPlan, limit: number, userId: string | null, now: number): Promise<ReversiRow[]>;
	get(id: string): Promise<ReversiRow | null>;
	load(rows: readonly ReversiRow[], now: number): Promise<ReversiMaterials[]>;
	idFromDate(date: number): string;
	createdAtFromId(id: string): number;
}
export class ReversiGameMissing extends Error {
	readonly code = 'NO_SUCH_GAME';
	readonly id = 'f13a03db-fae1-46c9-87f3-43c8165419e1';
	constructor() {
		super('No such game.');
	}
}
const listInput = compileInput<PaginationInput & { limit: number; my: boolean }>({
	type: 'object', properties: {
		limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
		sinceId: { type: 'string', format: 'misskey:id' }, untilId: { type: 'string', format: 'misskey:id' },
		sinceDate: { type: 'integer' }, untilDate: { type: 'integer' }, my: { type: 'boolean', default: false },
	}, required: [],
});
const showInput = compileInput<{ gameId: string }>({ type: 'object', properties: { gameId: { type: 'string', format: 'misskey:id' } }, required: ['gameId'] });
const verifyInput = compileInput<{ gameId: string; crc32: string }>({ type: 'object', properties: { gameId: { type: 'string', format: 'misskey:id' }, crc32: { type: 'string' } }, required: ['gameId', 'crc32'] });
export function renderReversi({ game, user1, user2 }: ReversiMaterials, createdAtFromId: ReversiReadPorts['createdAtFromId'], detail: boolean) {
	return {
		id: game.id, createdAt: new Date(createdAtFromId(game.id)).toISOString(),
		startedAt: game.startedAt?.toISOString() ?? null, endedAt: game.endedAt?.toISOString() ?? null,
		isStarted: game.isStarted, isEnded: game.isEnded,
		user1Id: game.user1Id, user2Id: game.user2Id, user1, user2, winnerId: game.winnerId,
		winner: game.winnerId ? [user1, user2].find(user => user.id === game.winnerId) : null,
		surrenderedUserId: game.surrenderedUserId, timeoutUserId: game.timeoutUserId, black: game.black,
		bw: ['random', '1', '2'].includes(game.bw) ? game.bw : 'random',
		isLlotheo: game.isLlotheo, canPutEverywhere: game.canPutEverywhere, loopedBoard: game.loopedBoard,
		timeLimitForEachTurn: game.timeLimitForEachTurn, noIrregularRules: game.noIrregularRules,
		...(detail ? { form1: game.form1, form2: game.form2, user1Ready: game.user1Ready, user2Ready: game.user2Ready, logs: game.logs, map: game.map } : {}),
	};
}
export function createReversiReader(ports: ReversiReadPorts) {
	return {
		async list(access: AccessRequest, value: unknown, now: number) {
			const input = listInput(value);
			const rows = await ports.list(planPagination(input, ports.idFromDate), input.limit, input.my ? access.credential?.userId ?? null : null, now);
			const materials = await ports.load(rows, now);
			return materials.map(row => renderReversi(row, ports.createdAtFromId, false));
		},
		async show(value: unknown, now: number) {
			const input = showInput(value);
			const row = await ports.get(input.gameId);
			if (!row) {
				throw new ReversiGameMissing();
			}
			return renderReversi((await ports.load([row], now))[0], ports.createdAtFromId, true);
		},
		async verify(value: unknown, now: number) {
			const input = verifyInput(value);
			const row = await ports.get(input.gameId);
			if (!row) {
				// The pinned checkCrc throws a plain error, despite declaring an unused API error.
				throw Error('game not found');
			}
			if (input.crc32 === row.crc32) {
				return { desynced: false };
			}
			return { desynced: true, game: renderReversi((await ports.load([row], now))[0], ports.createdAtFromId, true) };
		},
	};
}
