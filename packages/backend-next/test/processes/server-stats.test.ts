/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { WebSocket } from 'ws';
import { MiMeta } from 'backend-upstream/entities';
import { createTestDatabase } from '../helpers/database.js';
import { configuration, freePort, launch } from '../helpers/process.js';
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

async function start(enabled: boolean, env: NodeJS.ProcessEnv = {}) {
	await source.getRepository(MiMeta).upsert({ id: 'x', enableServerMachineStats: enabled }, ['id']);
	const port = await freePort();
	const config = await configuration({ ...database.config, http: { port }, processes: { ...database.config.processes, shutdownTimeoutMs: 5000 } });
	const http = launch('built/entrypoints/http.js', config.path, { NODE_ENV: 'production', MK_NO_DAEMONS: '', ...env });
	await http.ready;
	const socket = new WebSocket(`ws://127.0.0.1:${port}/streaming`);
	const messages: any[] = [];
	socket.on('message', data => messages.push(JSON.parse(data.toString())));
	await new Promise<void>((resolve, reject) => {
		socket.once('open', resolve); socket.once('error', reject); 
	});
	const send = (type: string, body: unknown) => socket.send(JSON.stringify({ type, body }));
	send('connect', { id: 'machine', channel: 'serverStats', pong: true });
	return { http, config, socket, messages, send };
}

test('normal HTTP entry samples real machine stats, replies to history, disconnects and stops on SIGTERM', async () => {
	const running = await start(true);
	try {
		await vi.waitFor(() => expect(running.messages).toContainEqual({ type: 'connected', body: { id: 'machine' } }));
		await vi.waitFor(() => expect(running.messages.some(m => m.body?.type === 'stats')).toBe(true), { timeout: 10000 });
		const sample = running.messages.find(m => m.body?.type === 'stats').body.body;
		expect(sample).toEqual({ cpu: expect.any(Number), mem: { used: expect.any(Number), active: expect.any(Number) }, net: { rx: expect.any(Number), tx: expect.any(Number) }, fs: { r: expect.any(Number), w: expect.any(Number) } });
		const logStart = running.messages.length;
		running.send('ch', { id: 'machine', type: 'requestLog', body: { id: 'machine-history-467', length: 1 } });
		await vi.waitFor(() => expect(running.messages.slice(logStart).some(m => m.body?.type === 'statsLog')).toBe(true));
		const history = running.messages.slice(logStart).find(m => m.body?.type === 'statsLog').body.body;
		expect(history).toHaveLength(1);
		expect(history[0]).toEqual(sample);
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
		running.socket.terminate(); await running.http.close(); await running.config.close();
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
		running.socket.terminate(); await running.http.close(); await running.config.close();
	}
});
