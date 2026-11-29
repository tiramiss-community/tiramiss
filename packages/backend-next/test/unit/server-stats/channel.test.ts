/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createStreamConnection, emptyStreamFacts } from '../../../src/modules/stream/public.js';
import type { ServerStatsSample } from '../../../src/modules/server-stats/public.js';

const sample: ServerStatsSample = { cpu: 0.5, mem: { used: 1, active: 2 }, net: { rx: 3, tx: 4 }, fs: { r: 5, w: 6 } };

test('public serverStats shares, emits stats/log through ch/channel and disposes on disconnect or replacement', async () => {
	const sent: unknown[] = [];
	const listeners = new Set<(value: ServerStatsSample) => void>();
	const readLog = vi.fn((length: unknown) => [sample].slice(0, length as number));
	const stream = createStreamConnection({
		facts: () => emptyStreamFacts(null), now: () => 0, send: value => sent.push(value), repack: async () => null, reaction: async () => undefined,
		serverStats: { subscribe(listener) {
			listeners.add(listener); return () => {
				listeners.delete(listener); 
			}; 
		}, readLog },
	});
	await stream.receive({ type: 'connect', body: { id: 'a', channel: 'serverStats', pong: true } });
	await stream.receive({ type: 'connect', body: { id: 'b', channel: 'serverStats', pong: true } });
	expect(listeners.size).toBe(1);
	for (const listener of listeners) {
		listener(sample); 
	}
	for (const [type, body] of [['ch', { id: 1, length: '1' }], ['channel', {}]] as const) {
		await stream.receive({ type, body: { id: 'a', type: 'requestLog', body } });
	}
	expect(readLog.mock.calls).toEqual([['1'], [undefined]]);
	expect(sent).toEqual([
		{ type: 'connected', body: { id: 'a' } },
		{ type: 'channel', body: { id: 'a', type: 'stats', body: sample } },
		{ type: 'channel', body: { id: 'a', type: 'statsLog', body: [sample] } },
		{ type: 'channel', body: { id: 'a', type: 'statsLog', body: [sample] } },
	]);
	await stream.receive({ type: 'disconnect', body: { id: 'a' } });
	expect(listeners.size).toBe(0);
	await stream.receive({ type: 'connect', body: { id: 'c', channel: 'serverStats' } });
	await stream.receive({ type: 'connect', body: { id: 'c', channel: 'unknown' } });
	expect(listeners.size).toBe(0);
	await stream.receive({ type: 'connect', body: { id: 'c', channel: 'serverStats' } });
	stream.dispose();
	expect(listeners.size).toBe(0);
});

test('disabled producer has a connectable public channel without history replies; malformed requests are ignored', async () => {
	const sent: unknown[] = [];
	const readLog = vi.fn(() => undefined);
	const stream = createStreamConnection({
		facts: () => emptyStreamFacts(null), now: () => 0, send: value => sent.push(value), repack: async () => null, reaction: async () => undefined,
		serverStats: { subscribe: () => () => {}, readLog },
	});
	await stream.receive({ type: 'connect', body: { id: 'stats', channel: 'serverStats', pong: true } });
	for (const body of [null, [], 1, 'log']) {
		await stream.receive({ type: 'ch', body: { id: 'stats', type: 'requestLog', body } });
	}
	expect(readLog).not.toHaveBeenCalled();
	await stream.receive({ type: 'ch', body: { id: 'stats', type: 'requestLog', body: {} } });
	expect(readLog).toHaveBeenCalledOnce();
	expect(sent).toEqual([{ type: 'connected', body: { id: 'stats' } }]);
	stream.dispose();
});
