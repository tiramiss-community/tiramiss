/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { beforeEach, expect, test, vi } from 'vitest';
import { serverStatsMetrics } from '../../../src/platform/server-stats.js';

const doubles = vi.hoisted(() => ({
	cpuUsage: vi.fn((callback: (value: number) => void) => callback(0.25)),
	mem: vi.fn(async () => ({ total: 2000, available: 1500, active: 300 })),
	networkInterfaceDefault: vi.fn(async () => 'default-test-interface'),
	networkStats: vi.fn(async (_iface: string) => [{ rx_sec: 10, tx_sec: 20 }, { rx_sec: 999, tx_sec: 999 }]),
	disksIO: vi.fn(async () => ({ rIO_sec: 30, wIO_sec: 40 })),
}));
vi.mock('os-utils', () => ({ cpuUsage: doubles.cpuUsage }));
vi.mock('systeminformation', () => doubles);
beforeEach(() => vi.clearAllMocks());

test('CPU uses the os-utils callback fraction and memory uses systeminformation fields', async () => {
	expect(await serverStatsMetrics.cpu()).toBe(0.25);
	expect(doubles.cpuUsage).toHaveBeenCalledOnce();
	expect(await serverStatsMetrics.mem()).toEqual({ total: 2000, available: 1500, active: 300 });
});

test('network selects the default interface and first result; disk uses disksIO rates', async () => {
	expect(await serverStatsMetrics.net()).toEqual({ rx_sec: 10, tx_sec: 20 });
	expect(doubles.networkStats).toHaveBeenCalledWith('default-test-interface');
	expect(await serverStatsMetrics.fs()).toEqual({ rIO_sec: 30, wIO_sec: 40 });
});

test('disk acquisition rejection falls back to zero; memory/network rejection reaches the sampler', async () => {
	const error = new Error('metric acquisition failed');
	doubles.disksIO.mockRejectedValueOnce(error);
	expect(await serverStatsMetrics.fs()).toEqual({ rIO_sec: 0, wIO_sec: 0 });
	doubles.mem.mockRejectedValueOnce(error);
	await expect(serverStatsMetrics.mem()).rejects.toThrow(error);
	doubles.networkStats.mockRejectedValueOnce(error);
	await expect(serverStatsMetrics.net()).rejects.toThrow(error);
});
