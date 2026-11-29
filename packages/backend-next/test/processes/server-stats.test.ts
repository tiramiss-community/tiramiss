/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { WebSocket } from 'ws';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import * as processHelpers from '../helpers/process.js';
import { MiMeta } from 'backend-upstream/entities';
import { createTestDatabase } from '../helpers/database.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createDataSource } from '../../src/platform/database/data-source.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let source: ReturnType<typeof createDataSource>;
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	source = await createDataSource(database.config.database).initialize();
});
afterAll(async () => {
	await source?.destroy();
	await database?.close();
});

async function waitForOpen(socket: WebSocket) {
	const controller = new AbortController();
	const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(database.config.processes.startupTimeoutMs)]);
	try {
		await Promise.race([
			once(socket, 'open', { signal }),
			once(socket, 'close', { signal }).then(([code]) => {
				throw new Error(`WebSocket closed before open: ${code}`);
			}),
		]);
	} finally {
		controller.abort();
	}
}

async function start(enabled: boolean, env: NodeJS.ProcessEnv = {}, connectSocket = (url: string) => new WebSocket(url)) {
	await source.getRepository(MiMeta).upsert({ id: 'x', enableServerMachineStats: enabled }, ['id']);
	const port = await processHelpers.freePort();
	const config = await processHelpers.configuration({ ...database.config, http: { port }, processes: { ...database.config.processes, shutdownTimeoutMs: 5000 } });
	let http: ReturnType<typeof processHelpers.launch> | undefined;
	let socket: WebSocket | undefined;
	let closing: Promise<void> | undefined;
	const close = () => closing ??= (async () => {
		const cleanup = [config.close()];
		if (http) {
			cleanup.push(http.close());
		}
		if (socket && socket.readyState !== WebSocket.CLOSED) {
			const pendingSocket = socket;
			cleanup.push(new Promise<void>(resolve => {
				pendingSocket.once('close', () => resolve());
				pendingSocket.terminate();
			}));
		}
		const results = await Promise.allSettled(cleanup);
		const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
		if (failures.length) {
			throw new AggregateError(failures, 'Server stats test cleanup failed');
		}
	})();
	try {
		const runningHttp = processHelpers.launch('built/entrypoints/http.js', config.path, { NODE_ENV: 'production', MK_NO_DAEMONS: '', ...env });
		http = runningHttp;
		await runningHttp.ready;
		const connectedSocket = connectSocket(`ws://127.0.0.1:${port}/streaming`);
		socket = connectedSocket;
		const messages: any[] = [];
		connectedSocket.on('message', data => messages.push(JSON.parse(data.toString())));
		// terminate() on a connecting socket emits an error while failure cleanup runs.
		connectedSocket.on('error', () => {});
		await waitForOpen(connectedSocket);
		const send = (type: string, body: unknown) => connectedSocket.send(JSON.stringify({ type, body }));
		send('connect', { id: 'machine', channel: 'serverStats', pong: true });
		return { http: runningHttp, config, socket: connectedSocket, messages, send, close };
	} catch (error) {
		try {
			await close();
		} catch (cleanupError) {
			throw new AggregateError([error, cleanupError], 'Server stats setup and cleanup failed');
		}
		throw error;
	}
}

test('normal HTTP entry samples real machine stats, replies to history, disconnects and stops on SIGTERM', async () => {
	const running = await start(true);
	try {
		await vi.waitFor(() => expect(running.messages).toContainEqual({ type: 'connected', body: { id: 'machine' } }));
		await vi.waitFor(() => expect(running.messages.some(m => m.body?.type === 'stats')).toBe(true), { timeout: 10000 });
		const sample = running.messages.find(m => m.body?.type === 'stats').body.body;
		expect(sample).toEqual({ cpu: expect.any(Number), mem: { used: expect.any(Number), active: expect.any(Number) }, net: { rx: expect.any(Number), tx: expect.any(Number) }, fs: { r: expect.any(Number), w: expect.any(Number) } });
		await vi.waitFor(() => expect(running.messages.filter(m => m.body?.type === 'stats').length).toBeGreaterThanOrEqual(3), { timeout: 10000 });
		const logStart = running.messages.length;
		running.send('ch', { id: 'machine', type: 'requestLog', body: { id: 'machine-history-467', length: 1 } });
		await vi.waitFor(() => expect(running.messages.slice(logStart).some(m => m.body?.type === 'statsLog')).toBe(true));
		const logIndex = running.messages.findIndex((m, index) => index >= logStart && m.body?.type === 'statsLog');
		const history = running.messages[logIndex].body.body;
		await vi.waitFor(() => expect(running.messages.slice(logIndex + 1).some(m => m.body?.type === 'stats')).toBe(true), { timeout: 10000 });
		const previousStats = running.messages.slice(0, logIndex).reverse().find(m => m.body?.id === 'machine' && m.body?.type === 'stats');
		expect(history).toHaveLength(1);
		expect(history[0]).toEqual(previousStats.body.body);
		running.send('disconnect', { id: 'machine' });
		running.send('connect', { id: 'barrier', channel: 'serverStats', pong: true });
		await vi.waitFor(() => expect(running.messages).toContainEqual({ type: 'connected', body: { id: 'barrier' } }));
		const sent = running.messages.length;
		await vi.waitFor(() => expect(running.messages.slice(sent).some(m => m.body?.id === 'barrier' && m.body.type === 'stats')).toBe(true), { timeout: 10000 });
		expect(running.messages.slice(sent).some(m => m.body?.id === 'machine')).toBe(false);
		const closed = new Promise(resolve => running.socket.once('close', resolve));
		running.http.child.kill('SIGTERM');
		expect((await running.http.exit).code, running.http.output()).toBe(0);
		await closed;
		expect(running.http.output()).not.toMatch(/server-stats.sample-failed|SHUTDOWN_TIMEOUT/);
	} finally {
		await running.close();
	}
});

test.each([{ enabled: false, env: {} }, { enabled: true, env: { NODE_ENV: 'test' } }, { enabled: true, env: { MK_NO_DAEMONS: '1' } }])('disabled machine observations keep the public channel silent including requestLog: %j', async ({ enabled, env }) => {
	const running = await start(enabled, env);
	try {
		await vi.waitFor(() => expect(running.messages).toContainEqual({ type: 'connected', body: { id: 'machine' } }));
		running.send('channel', { id: 'machine', type: 'requestLog', body: { id: 'disabled-machine-history-467', length: 200 } });
		await new Promise(resolve => setTimeout(resolve, 2500));
		expect(running.messages).toEqual([{ type: 'connected', body: { id: 'machine' } }]);
		running.http.child.kill('SIGTERM');
		expect((await running.http.exit).code, running.http.output()).toBe(0);
	} finally {
		await running.close();
	}
});

test('a child exiting before ready releases the child and temporary configuration', async () => {
	const configure = vi.spyOn(processHelpers, 'configuration');
	const originalLaunch = processHelpers.launch;
	let launched: ReturnType<typeof processHelpers.launch> | undefined;
	const spawn = vi.spyOn(processHelpers, 'launch').mockImplementationOnce((_entrypoint, path, env) => {
		launched = originalLaunch('built/entrypoints/cli.js', path, env);
		return launched;
	});
	try {
		await expect(start(true)).rejects.toThrow('Exited before ready');
		const config = await configure.mock.results[0].value;
		expect(existsSync(config.directory)).toBe(false);
		expect(launched!.child.exitCode !== null || launched!.child.signalCode !== null).toBe(true);
	} finally {
		await launched?.close();
		const config = await configure.mock.results[0]?.value;
		await config?.close();
		spawn.mockRestore();
		configure.mockRestore();
	}
});

test('a refused WebSocket releases the socket, live HTTP child and temporary configuration', async () => {
	const configure = vi.spyOn(processHelpers, 'configuration');
	const spawn = vi.spyOn(processHelpers, 'launch');
	const unusedPort = await processHelpers.freePort();
	let socket: WebSocket | undefined;
	let running: Awaited<ReturnType<typeof start>> | undefined;
	try {
		const starting = start(true, {}, () => {
			socket = new WebSocket(`ws://127.0.0.1:${unusedPort}/streaming`);
			return socket;
		});
		const outcome = await starting.then(value => {
			running = value;
			return undefined;
		}, error => error);
		expect(outcome).toBeInstanceOf(Error);
		expect(outcome.message).toMatch(/ECONNREFUSED/);
		expect(socket!.readyState).toBe(WebSocket.CLOSED);
		const config = await configure.mock.results[0].value;
		const http = spawn.mock.results[0].value;
		expect(existsSync(config.directory)).toBe(false);
		expect(http.child.exitCode !== null || http.child.signalCode !== null).toBe(true);
	} finally {
		await running?.close();
		socket?.terminate();
		await spawn.mock.results[0]?.value.close();
		const config = await configure.mock.results[0]?.value;
		await config?.close();
		spawn.mockRestore();
		configure.mockRestore();
	}
});
