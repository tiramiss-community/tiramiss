/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { Queue } from 'bullmq';
import { WebSocket } from 'ws';
import { MiAccessToken, MiUserProfile } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { openQueueHttp } from '../../src/composition/queue-http.js';
import { createBackendHttpApp } from '../../src/composition/note-http.js';
import { openPostingWebSocket } from '../../src/composition/posting-websocket.js';
import { closeHttp, listenHttp, registerHttpDrain } from '../../src/processes/http.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { createServerStats } from '../../src/platform/server-stats.js';
import { createTestDatabase } from '../helpers/database.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import type { ServerStatsReader } from '../../src/modules/server-stats/public.js';
import type { QueueStatsReader } from '../../src/modules/queue/public.js';

const corpus = JSON.parse(readFileSync(new URL('../../../../docs/superpowers/compatibility/stats-channels/corpus.json', import.meta.url), 'utf8'));
const logger = { info() {}, error() {} };
const delay = () => new Promise(resolve => setTimeout(resolve, 25));
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let seeded: Awaited<ReturnType<typeof seedRoleHttp>>;

beforeAll(async () => {
	database = await createTestDatabase();
	database.config.redisForJobQueue = { ...database.config.redis, db: 2, prefix: `${database.config.redis.prefix}-queues` };
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, logger);
	seeded = await seedRoleHttp(resources.dataSource);
	await resources.dataSource.getRepository(MiUserProfile).upsert({ userId: seeded.actors.ordinary.id, userHost: null }, ['userId']);
	await resources.dataSource.getRepository(MiAccessToken).insert({ id: seeded.codec.newId(Date.now()), userId: seeded.actors.ordinary.id, token: 'stats468-read-account', hash: 'stats468-read-account-hash', permission: ['read:account'] });
});
afterAll(async () => {
	await resources?.close();
	await database?.close();
});
afterEach(() => vi.useRealTimers());

function counted<T extends ServerStatsReader | QueueStatsReader>(reader: T, count: { value: number }): T {
	return { ...reader, subscribe(listener: any) {
		count.value++;
		const unsubscribe = reader.subscribe(listener);
		return () => {
			count.value--;
			unsubscribe();
		};
	} };
}

async function start() {
	const queue = await openQueueHttp(resources, database.config, () => {});
	let sequence = 0;
	const errors: unknown[] = [];
	const serverStats = createServerStats({ enabled: true, metrics: {
		cpu: async () => sequence++, mem: async () => ({ total: 20, available: 5, active: 10 }),
		net: async () => ({ rx_sec: 3, tx_sec: 4 }), fs: async () => ({ rIO_sec: 5, wIO_sec: 6 }),
	}, onError: error => errors.push(error) });
	const server = await listenHttp(createBackendHttpApp(resources, database.config, queue.api), database.config.http);
	const subscriptions = { server: { value: 0 }, queue: { value: 0 } };
	const streaming = await openPostingWebSocket(server, resources, database.config, error => errors.push(error), counted(queue.stats, subscriptions.queue), counted(serverStats, subscriptions.server));
	registerHttpDrain(server, streaming.close);
	const port = (server.address() as { port: number }).port;
	let closing: Promise<void> | undefined;
	return { port, queue, serverStats, subscriptions, errors, close: () => closing ??= (async () => {
		await closeHttp(server);
		await Promise.all([queue.close(), serverStats.close()]);
	})() };
}

async function connect(port: number, token?: string) {
	const socket = new WebSocket(`ws://127.0.0.1:${port}/streaming${token ? `?i=${token}` : ''}`);
	const messages: any[] = [];
	socket.on('message', data => messages.push(JSON.parse(data.toString())));
	socket.on('error', () => {});
	const controller = new AbortController();
	try {
		await once(socket, 'open', { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) });
	} catch (error) {
		socket.terminate();
		throw error;
	} finally {
		controller.abort();
	}
	return { socket, messages, send(type: string, body: unknown) {
		socket.send(JSON.stringify({ type, body }));
	} };
}

// The OS adapter is covered by server-stats.test.ts; fixed metrics make joint routing/counts deterministic here.
test('guest, native and read-account app share one queue observer and preserve joint logs/replacement/socket-close/HTTP-stop', async () => {
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
	const running = await start();
	const sockets: Awaited<ReturnType<typeof connect>>[] = [];
	const queue = new Queue('deliver', baseQueueOptions(database.config.redisForJobQueue, 'deliver', 5000));
	try {
		for (const token of [undefined, seeded.actors.ordinary.token, 'stats468-read-account']) {
			const socket = await connect(running.port, token);
			sockets.push(socket);
			socket.send('connect', { id: 'machine', channel: 'serverStats', pong: true });
			socket.send('connect', { id: 'queue', channel: 'queueStats', pong: true });
			await vi.waitFor(() => expect(socket.messages.filter(message => message.type === 'connected')).toHaveLength(2));
		}
		expect([running.subscriptions.server.value, running.subscriptions.queue.value]).toEqual([3, 3]);
		const observerCount = async () => String(await resources.redis.client('LIST')).split('\n').filter(line => line.includes(database.config.redisForJobQueue.prefix!) && line.includes('cmd=xread')).length;
		await vi.waitFor(async () => expect(await observerCount()).toBe(2));
		await queue.add('waiting-468', { hidden: 'payload-not-in-stats' });
		await vi.waitFor(async () => expect(running.queue.stats.readLog(200).length).toBeGreaterThan(0));
		const [guest, native, app] = sockets;
		const sampleCount = (socket: typeof guest, id: string) => socket.messages.filter(message => message.body?.id === id && message.body?.type === 'stats').length;
		const queueBefore = sampleCount(guest, 'queue');
		await vi.advanceTimersByTimeAsync(2000);
		await vi.waitFor(() => expect(sampleCount(guest, 'machine')).toBeGreaterThan(0));
		expect(sampleCount(guest, 'queue')).toBe(queueBefore);
		await vi.advanceTimersByTimeAsync(8000);
		await vi.waitFor(() => expect(sampleCount(guest, 'queue')).toBeGreaterThan(queueBefore));
		const queueSample = guest.messages.find(message => message.body?.id === 'queue' && message.body.type === 'stats');
		expect(queueSample.body.body.deliver.waiting).toBe(1);
		expect(JSON.stringify(queueSample)).not.toContain('payload-not-in-stats');
		for (const socket of [native, app]) {
			await vi.waitFor(() => expect(socket.messages).toContainEqual(queueSample));
		}
		for (const [index, body] of corpus.requests.entries()) {
			for (const [id, reader, accepts] of [
				['machine', running.serverStats, body !== null && typeof body === 'object' && !Array.isArray(body)],
				['queue', running.queue.stats, body !== null && typeof body === 'object' && !Array.isArray(body) && typeof body.id === 'string' && typeof body.length === 'number'],
			] as const) {
				const before = guest.messages.filter(message => message.body?.type === 'statsLog').length;
				guest.send(index % 2 === 0 ? 'ch' : 'channel', { id, type: 'requestLog', body });
				// Ack from a replacement of the other channel is an ordered receive barrier.
				const barrier = id === 'machine' ? 'queue' : 'machine';
				const acknowledgements = guest.messages.filter(message => message.type === 'connected').length;
				guest.send('connect', { id: barrier, channel: barrier === 'queue' ? 'queueStats' : 'serverStats', pong: true });
				await vi.waitFor(() => expect(guest.messages.filter(message => message.type === 'connected')).toHaveLength(acknowledgements + 1));
				const logs = guest.messages.filter(message => message.body?.type === 'statsLog');
				expect(logs).toHaveLength(before + Number(accepts));
				if (accepts) {
					expect(logs.at(-1)).toEqual({ type: 'channel', body: { id, type: 'statsLog', body: reader.readLog(body.length) } });
				}
			}
		}
		expect(native.messages.some(message => message.body?.type === 'statsLog')).toBe(false);
		expect(app.messages.some(message => message.body?.type === 'statsLog')).toBe(false);
		// The ID replacement drops queue, then the existing shared machine prevents another subscription/ack.
		guest.send('connect', { id: 'queue', channel: 'serverStats', pong: true });
		guest.send('connect', { id: 'machine', channel: 'serverStats', pong: true });
		await vi.waitFor(() => expect(running.subscriptions.queue.value).toBe(2));
		expect(running.subscriptions.server.value).toBe(3);
		const guestQueueSamples = sampleCount(guest, 'queue');
		await vi.advanceTimersByTimeAsync(10000);
		await vi.waitFor(() => expect(sampleCount(native, 'queue')).toBeGreaterThan(1));
		expect(sampleCount(guest, 'queue')).toBe(guestQueueSamples);
		guest.send('disconnect', { id: 'machine' });
		await vi.waitFor(() => expect(running.subscriptions.server.value).toBe(2));
		for (const socket of [guest, native]) {
			const closed = once(socket.socket, 'close');
			socket.socket.close();
			await closed;
		}
		await vi.waitFor(() => expect([running.subscriptions.server.value, running.subscriptions.queue.value]).toEqual([1, 1]));
		expect(await observerCount()).toBe(2);
		const closed = once(app.socket, 'close');
		await running.close();
		await closed;
		expect([running.subscriptions.server.value, running.subscriptions.queue.value]).toEqual([0, 0]);
		expect(await observerCount()).toBe(0);
		expect(vi.getTimerCount()).toBe(0);
		expect(running.errors).toEqual([]);
		const sent = sockets.map(socket => socket.messages.length);
		await vi.advanceTimersByTimeAsync(10000);
		await delay();
		expect(sockets.map(socket => socket.messages.length)).toEqual(sent);
	} finally {
		for (const socket of sockets) {
			socket.socket.terminate();
		}
		await running.close();
		await queue.obliterate({ force: true });
		await queue.close();
	}
});
