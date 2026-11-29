/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterEach, expect, test, vi } from 'vitest';
import { createServerStats } from '../../../src/platform/server-stats.js';

const metrics = {
	cpu: async () => 0.123456,
	mem: async () => ({ total: 100.58, available: 20.03, active: 60.66 }),
	net: async () => ({ rx_sec: -1, tx_sec: 33.35 }),
	fs: async () => ({ rIO_sec: null, wIO_sec: 5.56 }),
};
const expected = { cpu: 0.123, mem: { used: 80.6, active: 60.7 }, net: { rx: 0, tx: 33.4 }, fs: { r: 0, w: 5.6 } };
const turn = () => new Promise(resolve => setImmediate(resolve));
afterEach(() => vi.useRealTimers());

test('disabled measurement leaves no timer, observation or log responder', async () => {
	vi.useFakeTimers();
	const cpu = vi.fn(metrics.cpu);
	const stats = createServerStats({ enabled: false, metrics: { ...metrics, cpu }, onError: vi.fn() });
	await vi.advanceTimersByTimeAsync(10000);
	expect(cpu).not.toHaveBeenCalled();
	expect(stats.readLog(1)).toBeUndefined();
	expect(vi.getTimerCount()).toBe(0);
	await stats.close();
});

test('first sample, two-second interval, rounding, nonnegative rates and emission before history insertion', async () => {
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
	const stats = createServerStats({ enabled: true, metrics, onError: vi.fn() });
	const historyAtEmission: unknown[] = [];
	const sent: unknown[] = [];
	stats.subscribe(sample => {
		historyAtEmission.push(stats.readLog(1)); sent.push(sample); 
	});
	await turn();
	expect(sent).toEqual([expected]);
	expect(historyAtEmission).toEqual([[]]);
	expect(stats.readLog(1)).toEqual([expected]);
	await vi.advanceTimersByTimeAsync(1999);
	expect(sent).toHaveLength(1);
	await vi.advanceTimersByTimeAsync(1);
	expect(sent).toHaveLength(2);
	await stats.close();
	expect(vi.getTimerCount()).toBe(0);
});

test('history keeps the latest 200 samples newest-first and preserves JavaScript slice coercion', async () => {
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
	let cpu = 0;
	const stats = createServerStats({ enabled: true, metrics: { ...metrics, cpu: async () => cpu++ }, onError: vi.fn() });
	await turn();
	await vi.advanceTimersByTimeAsync(402000);
	expect(stats.readLog(undefined)).toHaveLength(200);
	expect(stats.readLog(undefined)![0].cpu).toBe(201);
	expect(stats.readLog(undefined)!.at(-1)!.cpu).toBe(2);
	expect(stats.readLog('2')).toHaveLength(2);
	expect(stats.readLog(-1)).toHaveLength(199);
	expect(stats.readLog(0)).toEqual([]);
	await stats.close();
});

test('a failed acquisition reports once, records nothing and the next tick can recover', async () => {
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
	const error = new Error('memory unavailable');
	const mem = vi.fn(metrics.mem).mockRejectedValueOnce(error);
	const onError = vi.fn();
	const stats = createServerStats({ enabled: true, metrics: { ...metrics, mem }, onError });
	await turn();
	expect(onError).toHaveBeenCalledWith(error);
	expect(stats.readLog(200)).toEqual([]);
	await vi.advanceTimersByTimeAsync(2000);
	expect(stats.readLog(1)).toEqual([expected]);
	await stats.close();
});

test('shutdown clears subscriptions/timer, waits ongoing acquisition and prevents late delivery', async () => {
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
	let release!: (value: number) => void;
	const cpu = vi.fn(() => new Promise<number>(resolve => {
		release = resolve; 
	}));
	const stats = createServerStats({ enabled: true, metrics: { ...metrics, cpu }, onError: vi.fn() });
	const sent = vi.fn();
	stats.subscribe(sent);
	let closed = false;
	const closing = stats.close().then(() => {
		closed = true; 
	});
	await turn();
	expect(closed).toBe(false);
	expect(vi.getTimerCount()).toBe(0);
	release(0.5);
	await closing;
	await vi.advanceTimersByTimeAsync(4000);
	expect(cpu).toHaveBeenCalledTimes(1);
	expect(sent).not.toHaveBeenCalled();
	expect(stats.readLog(1)).toBeUndefined();
});
