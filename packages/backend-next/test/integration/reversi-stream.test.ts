/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { WebSocket } from 'ws';
import { MiUser, MiUserProfile, MiMeta, MiReversiGame } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { openPostingWebSocket } from '../../src/composition/posting-websocket.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp, registerHttpDrain } from '../../src/processes/http.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { createTestDatabase } from '../helpers/database.js';
import { openReversiSetupSource } from '../helpers/reversi-setup-source.js';
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let source: Awaited<ReturnType<typeof openReversiSetupSource>>;
let server: Server;
const token = (id: string) => id.padEnd(16, '0');

async function waitFor(assertion: () => unknown | Promise<unknown>) {
	const deadline = performance.now() + 2000;
	for (;;) {
		try {
			return await assertion();
		} catch (error) {
			if (performance.now() >= deadline) {
				throw error;
			}
			await new Promise(resolve => setTimeout(resolve, 10));
		}
	}
}

const fixedId = (time: number) => createIdCodec('aidx').newId(time).slice(0, 8) + 'zzzzzzzz';
const now = Date.parse('2026-12-03T00:00:00Z');
const map = ['--------', '--------', '--------', '---wb---', '---bw---', '--------', '--------', '--------'];
beforeAll(async () => {
	vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now);
	vi.spyOn(Math, 'random').mockReturnValue(0.9);
	database = await createTestDatabase(); await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('reversi-stream-test'));
	await resources.dataSource.getRepository(MiMeta).insert({ id: 'singleton' });
	await resources.dataSource.getRepository(MiUser).insert(['alice', 'bob', 'carol'].map(id => ({ id, username: id, usernameLower: id, name: id, token: token(id) })));
	await resources.dataSource.getRepository(MiUserProfile).insert(['alice', 'bob', 'carol'].map(userId => ({ userId })));
	app = createBackendHttpApp(resources, database.config); server = await listenHttp(app, { port: 0 });
	const streaming = await openPostingWebSocket(server, resources, database.config, error => {
		throw error;
	});
	registerHttpDrain(server, streaming.close);
	source = await openReversiSetupSource(resources.dataSource, resources.redis, database.config);
});
afterAll(async () => {
	await source?.close();
	if (server) {
		await closeHttp(server);
	}
	if (app) {
		await drainHttpAppWork(app);
	}
	await resources?.close(); await database?.close();
	vi.restoreAllMocks(); vi.useRealTimers();
});

function origin(server: Server) {
	return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

async function reset(options: Partial<MiReversiGame> = {}) {
	await resources.dataSource.getRepository(MiReversiGame).createQueryBuilder().delete().execute();
	const keys = await resources.redis.keys(`${database.config.redis.keyPrefix}reversi:*`);
	if (keys.length) {
		await resources.redis.del(...keys.map(key => key.slice(database.config.redis.keyPrefix!.length)));
	}
	const id = fixedId(now);
	await resources.dataSource.getRepository(MiReversiGame).insert({ id, user1Id: 'alice', user2Id: 'bob', user1Ready: false, user2Ready: false, isStarted: false, isEnded: false, logs: [], map, bw: 'random', ...options });
	return id;
}

async function client(running: Server, gameId: unknown, actor: string | null = 'alice') {
	const ws = new WebSocket(`${origin(running).replace('http:', 'ws:')}/streaming${actor ? `?i=${token(actor)}` : ''}`);
	const messages: any[] = [];
	ws.on('message', data => messages.push(JSON.parse(data.toString())));
	await new Promise<void>((resolve, reject) => {
		ws.once('open', resolve); ws.once('error', reject);
	});
	ws.send(JSON.stringify({ type: 'connect', body: { id: 'g', channel: 'reversiGame', params: { gameId }, pong: true } }));
	await waitFor(() => expect(messages).toContainEqual({ type: 'connected', body: { id: 'g' } }));
	return { ws, messages, async subscribe(gameId: string, channelId = 'g') {
		const before = messages.filter(m => m.type === 'connected' && m.body.id === channelId).length;
		ws.send(JSON.stringify({ type: 'connect', body: { id: channelId, channel: 'reversiGame', params: { gameId }, pong: true } }));
		await waitFor(() => expect(messages.filter(m => m.type === 'connected' && m.body.id === channelId)).toHaveLength(before + 1));
	}, async command(type: string, body: unknown, envelope = 'ch') {
		ws.send(JSON.stringify({ type: envelope, body: { id: 'g', type, body } }));
		// A connect ack follows processing of the previous command envelope; persistence is observed separately.
		const id = `barrier${messages.length}`;
		ws.send(JSON.stringify({ type: 'connect', body: { id, channel: 'reversiGame', params: {}, pong: true } }));
		await waitFor(() => expect(messages).toContainEqual({ type: 'connected', body: { id } }));
		await source.idle();
	}, events: (): any[] => normalize(messages.filter(m => m.type === 'channel').map(m => m.body)) };
}

function normalize(value: any): any {
	if (Array.isArray(value)) {
		return value.map(normalize);
	}
	if (value instanceof Date) {
		return value.toISOString();
	}
	if (value && typeof value === 'object') {
		if (value.username && value.id) {
			return { id: value.id, username: value.username, name: value.name };
		}
		return Object.fromEntries(Object.entries(value).filter(([key]) => !['avatar', 'banner'].includes(key)).map(([key, value]) => [key, normalize(value)]));
	}
	return value;
}

async function snapshot(id: string) {
	const row = await resources.dataSource.getRepository(MiReversiGame).findOneBy({ id });
	const text = await resources.redis.get(`reversi:game:cache:${id}`);
	const cached = text ? JSON.parse(text) : null;
	if (cached) {
		expect(await resources.redis.ttl(`reversi:game:cache:${id}`)).toBeGreaterThan(3590);
	}
	return { row: normalize(row), cached: normalize(cached), turnTimer: await resources.redis.exists(`reversi:game:turnTimer:${id}:1`) };
}

async function started(options: Partial<MiReversiGame> = {}, withCache = true) {
	const id = await reset({ isStarted: true, startedAt: new Date(now), black: 1, bw: '1', ...options });
	if (withCache) {
		await source.service.get(id);
	}
	await resources.redis.setex(`reversi:game:turnTimer:${id}:1`, 90, '');
	return id;
}

test('a game subscription replaces its target and disconnect releases only that subscription', async () => {
	const results = [];
	for (const running of [source.server, server]) {
		const first = await reset();
		const second = fixedId(now - 10000);
		await resources.dataSource.getRepository(MiReversiGame).insert({ id: second, user1Id: 'alice', user2Id: 'bob', map, bw: 'random' });
		const actor = await client(running, first);
		const observer = await client(running, first, null);
		const next = await client(running, second, 'bob');
		try {
			await actor.command('updateSettings', { key: 'bw', value: '1' });
			await waitFor(() => expect(observer.events()).toHaveLength(1));
			expect(next.events()).toEqual([]);
			await observer.subscribe(second);
			await actor.command('updateSettings', { key: 'bw', value: '2' });
			await waitFor(() => expect(actor.events()).toHaveLength(2));
			await next.command('updateSettings', { key: 'isLlotheo', value: true }, 'channel');
			await waitFor(() => expect(observer.events()).toHaveLength(2));
			expect(observer.events().map(event => event.type)).toEqual(['updateSettings', 'updateSettings']);
			expect(observer.events()[1].body).toEqual({ userId: 'bob', key: 'isLlotheo', value: true });
			observer.ws.send(JSON.stringify({ type: 'disconnect', body: { id: 'g' } }));
			await observer.command('ready', true);
			await observer.subscribe(second, 'fence');
			await next.command('ready', true);
			await waitFor(() => expect(next.events()).toHaveLength(2));
			await waitFor(() => expect(observer.events().filter(event => event.id === 'fence')).toHaveLength(1));
			expect(observer.events().filter(event => event.id === 'g')).toHaveLength(2);
			expect(actor.events()).toHaveLength(2);
			results.push({ first: await snapshot(first), second: await snapshot(second), events: [actor.events(), observer.events(), next.events()] });
		} finally {
			actor.ws.terminate(); observer.ws.terminate(); next.ws.terminate();
		}
	}
	expect(results[1]).toEqual(results[0]);
});

test('an actual legal move reaches both participants, signed-in spectator and guest only for its game', async () => {
	const results = [];
	for (const running of [source.server, server]) {
		const id = await started();
		const clients = await Promise.all(['alice', 'bob', 'carol', null].map(actor => client(running, id, actor)));
		const other = await client(running, fixedId(now - 10000), null);
		try {
			await clients[0].command('putStone', { pos: 19, id: 'audience-move' }, 'channel');
			await waitFor(() => expect(clients.map(c => c.events().length)).toEqual([1, 1, 1, 1]));
			expect(other.events()).toEqual([]);
			for (const c of clients) {
				expect(c.events()).toEqual(clients[0].events());
			}
			expect(clients[0].events()[0]).toMatchObject({ type: 'log', body: { id: 'audience-move', pos: 19 } });
			results.push({ state: await snapshot(id), events: clients.map(c => c.events()) });
		} finally {
			for (const c of [...clients, other]) {
				c.ws.terminate();
			}
		}
	}
	expect(results[1]).toEqual(results[0]);
});

test('two sockets reading the same turn retain the pinned non-atomic duplicate publication outcome', async () => {
	const results = [];
	for (const running of [source.server, server]) {
		const id = await started();
		const a = await client(running, id);
		const b = await client(running, id);
		const spectator = await client(running, id, null);
		let release!: () => void;
		const gate = new Promise<void>(resolve => {
			release = resolve;
		});
		const get = resources.redis.get.bind(resources.redis);
		let reads = 0;
		const spy = vi.spyOn(resources.redis, 'get').mockImplementation(async (...args: any[]) => {
			const value = await (get as any)(...args);
			if (args[0] === `reversi:game:cache:${id}` && reads < 2) {
				reads++;
				await gate;
			}
			return value;
		});
		try {
			a.ws.send(JSON.stringify({ type: 'ch', body: { id: 'g', type: 'putStone', body: { pos: 19, id: 'race-a' } } }));
			b.ws.send(JSON.stringify({ type: 'channel', body: { id: 'g', type: 'putStone', body: { pos: 19, id: 'race-b' } } }));
			await waitFor(() => expect(reads).toBe(2));
			release();
			await waitFor(() => expect(spectator.events()).toHaveLength(2));
			await waitFor(async () => expect(await resources.redis.exists(`reversi:game:turnTimer:${id}:0`)).toBe(1));
			await source.idle();
			const state = await snapshot(id);
			expect(state.row.logs).toEqual([]);
			expect(state.cached.logs).toEqual([[now, 1, 0, 19]]);
			const events = spectator.events().sort((a, b) => a.body.id.localeCompare(b.body.id));
			expect(events.map(event => event.body.id)).toEqual(['race-a', 'race-b']);
			results.push({ state, events });
		} finally {
			release(); spy.mockRestore();
			a.ws.terminate(); b.ws.terminate(); spectator.ws.terminate();
		}
	}
	expect(results[1]).toEqual(results[0]);
});

test('stopping the normal websocket composition closes clients and releases its Redis subscription', async () => {
	const id = await started();
	const appForStop = createBackendHttpApp(resources, database.config);
	const stopping = await listenHttp(appForStop, { port: 0 });
	const topic = new URL(database.config.url).host;
	const count = async () => Number((await resources.redis.pubsub('NUMSUB', topic) as [string, number])[1]);
	const before = await count();
	const streaming = await openPostingWebSocket(stopping, resources, database.config, error => {
		throw error;
	});
	registerHttpDrain(stopping, streaming.close);
	const c = await client(stopping, id, null);
	try {
		expect(await count()).toBe(before + 1);
		await resources.postingStream.reversiGame(id, 'log', { id: 'before-stop' });
		await waitFor(() => expect(c.events()).toHaveLength(1));
		await closeHttp(stopping);
		await waitFor(() => expect(c.ws.readyState).toBe(WebSocket.CLOSED));
		await waitFor(async () => expect(await count()).toBe(before));
		await resources.postingStream.reversiGame(id, 'log', { id: 'after-stop' });
		expect(c.events()).toHaveLength(1);
		expect(await resources.redis.exists(`reversi:game:turnTimer:${id}:1`)).toBe(1);
	} finally {
		c.ws.terminate();
		if (stopping.listening) {
			await closeHttp(stopping);
		}
		await drainHttpAppWork(appForStop);
	}
});
