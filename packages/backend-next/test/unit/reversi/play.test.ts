/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import { Game } from 'misskey-reversi';
import { createReversiPlay } from '../../../src/modules/reversi/play.js';
import type { ReversiRow } from '../../../src/modules/reversi/read.js';

function fixture(overrides: Partial<ReversiRow> = {}) {
	let row = { id: 'game', user1Id: 'alice', user2Id: 'bob', isStarted: true, isEnded: false, black: 1,
		map: ['--------', '--------', '--------', '---wb---', '---bw---', '--------', '--------', '--------'],
		logs: [], isLlotheo: false, canPutEverywhere: false, loopedBoard: false, timeLimitForEachTurn: 90,
		...overrides } as ReversiRow;
	const cache = vi.fn((game: ReversiRow) => {
 row = game; 
});
	const bake = vi.fn(async (game: ReversiRow) => game);
	const publish = vi.fn();
	const turnTimer = vi.fn();
	const hasTurnTimer = vi.fn(async () => true);
	const get = vi.fn(async () => row);
	const play = createReversiPlay({ get, cache, bake, publish, turnTimer, hasTurnTimer, now: () => 1234, pack: async game => game });
	return { play, get, cache, bake, publish, turnTimer, hasTurnTimer, get row() {
 return row; 
} };
}

test('a legal put updates cached logs and CRC, emits its client ID, and renews the next turn only', async () => {
	const f = fixture();
	await f.play.putStone('game', 'bob', 19, 'wrong-turn');
	await f.play.putStone('game', 'spectator', 19, 'outsider');
	await f.play.putStone('game', 'alice', 0, 'invalid');
	expect(f.cache).not.toHaveBeenCalled();
	await f.play.putStone('game', 'alice', 19, 'operation');
	await f.play.putStone('game', 'alice', 19, 'operation');
	expect(f.row.logs).toEqual([[1234, 1, 0, 19]]);
	const engine = new Game(f.row.map, { isLlotheo: false, canPutEverywhere: false, loopedBoard: false }); engine.putStone(19);
	expect(f.row.crc32).toBe(engine.calcCrc32().toString());
	expect(f.publish).toHaveBeenCalledExactlyOnceWith('game', 'log', { time: 1234, player: true, operation: 'put', pos: 19, id: 'operation' });
	expect(f.turnTimer).toHaveBeenCalledExactlyOnceWith('game', 90, false);
	expect(f.bake).not.toHaveBeenCalled();
});

test('a terminal put saves the final logs and winner before ended; replay does nothing', async () => {
	const f = fixture({ map: ['bw-'], canPutEverywhere: true });
	await f.play.putStone('game', 'alice', 2, null);
	expect(f.row).toMatchObject({ isEnded: true, winnerId: 'alice', surrenderedUserId: null, timeoutUserId: null, endedAt: new Date(1234) });
	expect(f.bake).toHaveBeenCalledOnce();
	expect(f.publish.mock.calls.map(call => call[1])).toEqual(['log', 'ended']);
	expect(f.turnTimer).not.toHaveBeenCalled();
	await f.play.putStone('game', 'alice', 2, null);
	expect(f.bake).toHaveBeenCalledOnce();
});

test('timeout tests the restored current color and saves only after its key expires', async () => {
	const f = fixture({ black: 2 });
	await f.play.claimTimeIsUp('game');
	expect(f.hasTurnTimer).toHaveBeenCalledWith('game', true);
	expect(f.bake).not.toHaveBeenCalled();
	f.hasTurnTimer.mockResolvedValue(false);
	await f.play.claimTimeIsUp('game');
	expect(f.row).toMatchObject({ winnerId: 'alice', timeoutUserId: 'bob', surrenderedUserId: null });
	await f.play.claimTimeIsUp('game');
	expect(f.bake).toHaveBeenCalledOnce();
});

for (const race of ['ended', 'missing'] as const) {
	test(`surrender rechecks after public validation when the game becomes ${race}`, async () => {
		const f = fixture();
		f.get.mockResolvedValueOnce(f.row).mockResolvedValueOnce(race === 'ended' ? { ...f.row, isEnded: true, winnerId: 'alice', timeoutUserId: 'bob' } : null as never);
		const call = f.play.surrender(createAccessRequest({ requireCredential: true }, { userId: 'alice', native: true }), { gameId: 'game' }, async () => ({ isSuspended: false, isModerator: false, isAdministrator: false }));
		if (race === 'missing') {
			await expect(call).rejects.toThrow('game not found');
		} else {
			await expect(call).resolves.toBeUndefined();
		}
		expect(f.bake).not.toHaveBeenCalled();
		expect(f.publish).not.toHaveBeenCalled();
	});
}
