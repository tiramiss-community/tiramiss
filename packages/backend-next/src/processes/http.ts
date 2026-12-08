/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createServer, type Server } from 'node:http';
import { chmod } from 'node:fs/promises';
import { existsSync, unlinkSync } from 'node:fs';
import { getRequestListener } from '@hono/node-server';
import { drainHttpAppWork } from '../composition/http-app-work.js';
import { createBackendHttpApp } from '../composition/http-app.js';
import { openPostingWebSocket } from '../composition/posting-websocket.js';
import { openQueueHttp } from '../composition/queue-http.js';
import { createHttpAccessLog, type HttpAccessLog } from '../http/access-log.js';
import { createServerStats, serverStatsMetrics } from '../platform/server-stats.js';
import { startManagedProcess } from './lifecycle.js';
import type { Hono } from 'hono';
import type { RuntimeConfig } from '../config/types.js';

interface HttpState {
	draining: boolean;
	active: Set<Promise<void>>;
	drainers: Set<() => Promise<void>>;
	afterRequests(): Promise<void>;
}

const states = new WeakMap<Server, HttpState>();

export async function listenHttp(app: Hono, config: RuntimeConfig['http'], accessLog?: HttpAccessLog): Promise<Server> {
	const state: HttpState = { draining: false, active: new Set(), drainers: new Set(), afterRequests: () => drainHttpAppWork(app) };
	const listener = getRequestListener(app.fetch);

	const server: Server = createServer((request, response) => {
		accessLog?.observe(request, response);
		if (state.draining) {
			const headers: Record<string, string> = { Connection: 'close' };
			if (['/healthz', '/healthz/'].includes(request.url?.split('?')[0] ?? '')) {
				headers['Cache-Control'] = 'no-store';
				headers['Content-Length'] = '0';
			}
			response.writeHead(503, headers);
			response.end();
			return;
		}

		response.once('finish', () => {
			// finish の時点ではまだ idle 扱いでないことがある。即時に閉じるだけでは keep-alive が残る。
			if (state.draining) {
				setImmediate(() => {
					server.closeIdleConnections();
				});
			}
		});

		const handling = Promise.resolve(listener(request, response));
		state.active.add(handling);
		void handling.then(
			() => {
				state.active.delete(handling);
			},
			(error) => {
				state.active.delete(handling);
				response.destroy(error instanceof Error ? error : undefined);
			},
		);
	});

	states.set(server, state);
	if (config.socket && existsSync(config.socket)) {
		// Match upstream's path replacement, including ordinary files and live sockets.
		unlinkSync(config.socket);
	}
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		const ready = () => {
			server.off('error', reject);
			resolve();
		};
		if (config.socket) {
			server.listen(config.socket, ready);
		} else {
			server.listen(config.port ?? 3000, ready);
		}
	});

	try {
		if (config.socket && config.chmodSocket) {
			await chmod(config.socket, config.chmodSocket);
		}
	} catch (error) {
		await closeHttp(server);
		throw error;
	}

	return server;
}

export function registerHttpDrain(server: Server, drain: () => Promise<void>): void {
	const state = states.get(server);
	if (!state) {
		throw new Error('HTTP server not managed');
	}
	state.drainers.add(drain);
}

export async function closeHttp(server: Server): Promise<void> {
	const state = states.get(server);
	if (!state) {
		throw new Error('HTTP server not managed');
	}

	state.draining = true;
	const results = await Promise.allSettled([
		...Array.from(state.drainers, drain => drain()),
		new Promise<void>((resolve, reject) => {
			server.close((error) => {
				if (error) {
					reject(error);
				} else {
					resolve();
				}
			});
			server.closeIdleConnections();
		}),
		// 切断しても受理済みの処理は続くため、ソケットだけを待つと処理中に DB を閉じてしまう。
		// 一件の失敗で他の処理の待機まで打ち切らないよう、all ではなく allSettled を使う。
		Promise.allSettled([...state.active]),
	]);
	// A failed drainer must not release Redis while accepted handlers can still start publication.
	const failures: unknown[] = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
	try {
		await state.afterRequests();
	} catch (error) {
		failures.push(error);
	}
	if (failures.length === 1) {
		throw failures[0];
	}
	if (failures.length > 1) {
		throw new AggregateError(failures, 'HTTP_DRAIN_FAILED');
	}
}

export function startHttp(config: RuntimeConfig) {
	return startManagedProcess('http', config, async (resources, reportFailure) => {
		let ready = false;
		const queues = await openQueueHttp(resources, config, reportFailure);
		let server: Server;
		let serverStats: ReturnType<typeof createServerStats> | undefined;
		try {
			serverStats = createServerStats({
				enabled: process.env.NODE_ENV !== 'test' && !process.env.MK_NO_DAEMONS && (await resources.meta.fetch()).enableServerMachineStats,
				metrics: serverStatsMetrics,
				onError: error => resources.logger.error('server-stats.sample-failed', { error }),
			});
			const accessLog = createHttpAccessLog(config.logging, resources.logger);
			const app = createBackendHttpApp(resources, config, queues.api, () => ready, accessLog?.middleware);
			server = await listenHttp(app, config.http, accessLog);
		} catch (error) {
			await serverStats?.close();
			await queues.close();
			throw error;
		}
		registerHttpDrain(server, queues.stats.close);
		registerHttpDrain(server, serverStats.close);
		try {
			const streaming = await openPostingWebSocket(server, resources, config, reportFailure, queues.stats, serverStats);
			registerHttpDrain(server, streaming.close);
		} catch (error) {
			await closeHttp(server);
			await queues.close();
			throw error;
		}
		ready = true;
		return async () => {
			ready = false;
			try {
				await closeHttp(server);
			} finally {
				await queues.close();
			}
		};
	});
}
