/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createReversiSetup, validReversiSetting } from '../../../src/modules/reversi/setup.js';
import type { ReversiRow } from '../../../src/modules/reversi/read.js';

function fixture() {
	let row = { id: 'game', user1Id: 'alice', user2Id: 'bob', user1Ready: false, user2Ready: false, isStarted: false, isEnded: false,
		bw: '1', map: ['--------', '--------', '--------', '---wb---', '---bw---', '--------', '--------', '--------'],
		isLlotheo: false, canPutEverywhere: false, loopedBoard: false, timeLimitForEachTurn: 90 } as ReversiRow | null;
	const timers: (() => Promise<void>)[] = [];
	const events: unknown[] = [];
	const save = vi.fn(async (game: ReversiRow) => row = game);
	const setup = createReversiSetup({
		get: async () => row, cache: game => {
			row = game;
		}, bake: save,
		remove: async () => {
			row = null;
		}, publish: (_id, type, body) => {
			events.push({ type, body });
		},
		pack: async game => game, turnTimer: vi.fn(), schedule: fn => {
			timers.push(fn);
		}, now: () => 123456789, random: () => 0.9,
	});
	return { setup, timers, events, save, get row() {
		return row;
	} };
}

test('the three-second callback rechecks readiness and cancellation before saving a start', async () => {
	const f = fixture();
	await f.setup.ready('game', 'alice', true);
	await f.setup.ready('game', 'bob', true);
	expect(f.timers).toHaveLength(1);
	await f.setup.ready('game', 'bob', false);
	await f.timers[0]();
	expect(f.save).not.toHaveBeenCalled();
	await f.setup.ready('game', 'bob', true);
	await f.setup.cancel('game', 'alice');
	await f.timers[1]();
	expect(f.save).not.toHaveBeenCalled();
	expect(f.events.at(-1)).toEqual({ type: 'canceled', body: { userId: 'alice' } });
});

test('only the sender readiness blocks settings and spectators cannot mutate any setting', async () => {
	const f = fixture();
	await f.setup.ready('game', 'bob', true);
	await f.setup.updateSettings('game', 'alice', 'bw', '2');
	expect(f.row!.bw).toBe('2');
	await f.setup.updateSettings('game', 'bob', 'bw', '1');
	await f.setup.updateSettings('game', 'spectator', 'bw', '1');
	await f.setup.ready('game', 'spectator', true);
	await f.setup.cancel('game', 'spectator');
	expect(f.row).toMatchObject({ bw: '2', user1Ready: false, user2Ready: true });
});

test('repeated ready timers recheck started state and never restart an already started game', async () => {
	const f = fixture();
	await f.setup.ready('game', 'alice', true);
	await f.setup.ready('game', 'bob', true);
	await f.setup.ready('game', 'bob', true);
	await f.timers[0]();
	await f.timers[1]();
	expect(f.save).toHaveBeenCalledTimes(1);
	expect(f.row).toMatchObject({ isStarted: true, black: 1 });
});

test.each([
	['map', ['--', 'bw'], true], ['map', [], true], ['map', ['--', 3], false], ['map', '--', false],
	['bw', 'random', true], ['bw', '1', true], ['bw', '2', true], ['bw', 1, false], ['bw', '3', false],
	['isLlotheo', false, true], ['canPutEverywhere', true, true], ['loopedBoard', true, true], ['isLlotheo', 1, false],
	['timeLimitForEachTurn', 0, true], ['timeLimitForEachTurn', 0.5, true], ['timeLimitForEachTurn', -1, false],
	['timeLimitForEachTurn', NaN, false], ['unknown', true, false], [null, null, false],
])('settings validation matches upstream for %s = %s', (key, value, expected) => {
	expect(validReversiSetting(key, value)).toBe(expected);
});
