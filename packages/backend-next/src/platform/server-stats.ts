/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { cpuUsage } from 'os-utils';
import type { ServerStatsReader, ServerStatsSample } from '../modules/server-stats/public.js';

export interface ServerStatsMetrics {
	cpu(): Promise<number>;
	mem(): Promise<{ total: number; available: number; active: number }>;
	net(): Promise<{ rx_sec: number; tx_sec: number }>;
	fs(): Promise<{ rIO_sec?: number | null; wIO_sec?: number | null }>;
}

export function createServerStats(options: {
	enabled: boolean;
	metrics: ServerStatsMetrics;
	onError(error: unknown): void;
}): ServerStatsReader & { close(): Promise<void> } {
	const listeners = new Set<(sample: ServerStatsSample) => void>();
	const history: ServerStatsSample[] = [];
	const pending = new Set<Promise<void>>();
	let closing = false;
	let closePromise: Promise<void> | undefined;
	const round = (value: number) => Math.round(value * 10) / 10;
	const tick = () => {
		if (closing) {
			return;
		}
		const task = (async () => {
			const cpu = await options.metrics.cpu();
			const mem = await options.metrics.mem();
			const net = await options.metrics.net();
			const fs = await options.metrics.fs();
			if (closing) {
				return;
			}
			const sample: ServerStatsSample = {
				cpu: Math.round(cpu * 1000) / 1000,
				mem: { used: round(mem.total - mem.available), active: round(mem.active) },
				net: { rx: round(Math.max(0, net.rx_sec)), tx: round(Math.max(0, net.tx_sec)) },
				fs: { r: round(Math.max(0, fs.rIO_sec ?? 0)), w: round(Math.max(0, fs.wIO_sec ?? 0)) },
			};
			for (const listener of listeners) {
				listener(sample);
			}
			history.unshift(sample);
			if (history.length > 200) {
				history.pop();
			}
		})().catch(options.onError);
		pending.add(task);
		void task.then(() => pending.delete(task), () => pending.delete(task));
	};
	if (options.enabled) {
		tick();
	}
	const timer = options.enabled ? setInterval(tick, 2000) : undefined;
	return {
		subscribe(listener) {
			if (!closing && options.enabled) {
				listeners.add(listener);
			}
			return () => {
				listeners.delete(listener);
			};
		},
		readLog(length) {
			// The upstream channel accepts every object and delegates coercion to Array.slice.
			return options.enabled && !closing ? history.slice(0, length as number) : undefined;
		},
		close() {
			return closePromise ??= (async () => {
				closing = true;
				clearInterval(timer);
				listeners.clear();
				while (pending.size) {
					await Promise.allSettled([...pending]);
				}
			})();
		},
	};
}

export const serverStatsMetrics: ServerStatsMetrics = {
	cpu: () => new Promise(resolve => cpuUsage(resolve)),
	async mem() {
		const si = await import('systeminformation');
		return si.mem();
	},
	async net() {
		const si = await import('systeminformation');
		const iface = await si.networkInterfaceDefault();
		return (await si.networkStats(iface))[0];
	},
	async fs() {
		const si = await import('systeminformation');
		return si.disksIO().catch(() => ({ rIO_sec: 0, wIO_sec: 0 }));
	},
};
