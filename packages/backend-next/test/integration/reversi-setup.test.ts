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
import { createReversiSetupStream } from '../../src/composition/reversi-setup-stream.js';
import { createReversiSetupStore } from '../../src/platform/database/reversi-setup.js';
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
let timers: (() => Promise<unknown>)[] = [];
let captureTimers = true;
const timerHandles = new Map<ReturnType<typeof setTimeout>, () => Promise<unknown>>();

beforeAll(async () => {
	vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now);
	vi.spyOn(Math, 'random').mockReturnValue(0.9);
	const timeout = globalThis.setTimeout;
	const clear = globalThis.clearTimeout;
	vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => Promise<unknown>, delay: number, ...args: unknown[]) => {
		if (delay === 3000 && captureTimers) {
			timers.push(callback);
			const handle = {} as ReturnType<typeof setTimeout>;
			timerHandles.set(handle, callback);
			return handle;
		}
		return timeout(callback, delay, ...args);
	}) as typeof setTimeout);
	vi.spyOn(globalThis, 'clearTimeout').mockImplementation(handle => {
		const callback = timerHandles.get(handle as ReturnType<typeof setTimeout>);
		if (callback) {
			timers = timers.filter(value => value !== callback);
			timerHandles.delete(handle as ReturnType<typeof setTimeout>);
		} else {
			clear(handle);
		}
	});
	database = await createTestDatabase(); await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('reversi-setup-test'));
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
	timers = []; timerHandles.clear();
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
	return { ws, messages, async command(type: string, body: unknown, envelope = 'ch') {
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

async function tick() {
	const callbacks = timers.splice(0); for (const callback of callbacks) {
		await callback();
	} await source.idle();
}

for (const actor of ['alice', 'bob', 'carol', null]) {
	test(`real WS settings/ready/cancel permission and guest observation: ${actor}`, async () => {
		const results = [];
		for (const running of [source.server, server]) {
			const id = await reset(); const c = await client(running, id, actor); const guest = await client(running, id, null);
			try {
				await c.command('updateSettings', { key: 'bw', value: '2' }, 'channel');
				if (actor !== null) {
					await waitFor(async () => expect((await snapshot(id)).cached).not.toBeNull());
				}
				if (actor === 'alice' || actor === 'bob') {
					await waitFor(async () => expect((await snapshot(id)).cached?.bw).toBe('2'));
				}
				await c.command('ready', true);
				const allowed = actor === 'alice' || actor === 'bob';
				if (allowed) {
					await waitFor(() => expect(guest.events()).toHaveLength(2));
				}
				const before = await snapshot(id);
				expect(before.row!.user1Ready).toBe(false); expect(before.row!.bw).toBe('random');
				await c.command('updateSettings', { key: 'bw', value: '1' });
				await c.command('cancel', null);
				if (allowed) {
					await waitFor(() => expect(guest.events()).toHaveLength(3)); await waitFor(async () => expect((await snapshot(id)).row).toBeNull());
				}
				results.push({ before, after: await snapshot(id), events: guest.events() });
			} finally {
				c.ws.terminate(); guest.ws.terminate();
			}
		}
		expect(results[1]).toEqual(results[0]);
	});
}

test('both ready start at the delayed recheck, bake settings and publish initial CRC through real WS', async () => {
	const results = [];
	for (const running of [source.server, server]) {
		const id = await reset(); const a = await client(running, id); const b = await client(running, id, 'bob');
		try {
			await a.command('updateSettings', { key: 'timeLimitForEachTurn', value: 45 });
			await waitFor(async () => expect((await snapshot(id)).cached?.timeLimitForEachTurn).toBe(45));
			await a.command('ready', true);
			await waitFor(async () => expect((await snapshot(id)).cached?.user1Ready).toBe(true)); await b.command('ready', true);
			await waitFor(async () => expect((await snapshot(id)).cached?.user2Ready).toBe(true));
			await waitFor(() => expect(timers).toHaveLength(1));
			expect((await snapshot(id)).row!.isStarted).toBe(false);
			await tick();
			await waitFor(() => expect(a.events().some(event => event.type === 'started')).toBe(true));
			await waitFor(async () => expect((await snapshot(id)).turnTimer).toBe(1));
			const after = await snapshot(id);
			expect(after.row).toMatchObject({ isStarted: true, black: 1, timeLimitForEachTurn: 45, startedAt: new Date(now).toISOString(), user1Ready: true, user2Ready: true });
			expect(after.row!.crc32).toMatch(/^\d+$/);
			await a.command('cancel', null); await a.command('ready', false); await a.command('updateSettings', { key: 'bw', value: '2' });
			results.push({ after: await snapshot(id), events: a.events() });
		} finally {
			a.ws.terminate(); b.ws.terminate();
		}
	}
	expect(results[1]).toEqual(results[0]);
});

for (const action of ['unready', 'cancel']) {
	test(`the ready callback rechecks ${action} immediately before start`, async () => {
		const results = [];
		for (const running of [source.server, server]) {
			const id = await reset(); const a = await client(running, id); const b = await client(running, id, 'bob');
			try {
				await a.command('ready', true);
			await waitFor(async () => expect((await snapshot(id)).cached?.user1Ready).toBe(true)); await b.command('ready', true);
			await waitFor(async () => expect((await snapshot(id)).cached?.user2Ready).toBe(true));
				await waitFor(() => expect(timers).toHaveLength(1));
				await b.command(action === 'cancel' ? 'cancel' : 'ready', action === 'cancel' ? null : false);
				await waitFor(async () => {
					const state = await snapshot(id);
					expect(action === 'cancel' ? state.cached : state.cached?.user2Ready).toBe(action === 'cancel' ? null : false);
				});
				await tick();
				expect(a.events().some(event => event.type === 'started')).toBe(false);
				results.push({ snapshot: await snapshot(id), events: a.events() });
			} finally {
				a.ws.terminate(); b.ws.terminate();
			}
		}
		expect(results[1]).toEqual(results[0]);
	});
}

for (const initialMap of [['b'], ['w'], ['-']]) {
	test(`a terminal initial board emits ended without started or a turn timer: ${initialMap}`, async () => {
		const results = [];
		for (const running of [source.server, server]) {
			const id = await reset({ map: initialMap, bw: '2' }); const a = await client(running, id); const b = await client(running, id, 'bob');
			try {
				await a.command('ready', true);
			await waitFor(async () => expect((await snapshot(id)).cached?.user1Ready).toBe(true)); await b.command('ready', true);
			await waitFor(async () => expect((await snapshot(id)).cached?.user2Ready).toBe(true)); await waitFor(() => expect(timers).toHaveLength(1)); await tick();
				await waitFor(() => expect(a.events().at(-1)?.type).toBe('ended'));
				expect((await snapshot(id)).turnTimer).toBe(0);
				results.push({ snapshot: await snapshot(id), events: a.events() });
			} finally {
				a.ws.terminate(); b.ws.terminate();
			}
		}
		expect(results[1]).toEqual(results[0]);
	});
}

test('invalid IDs subscribe, malformed settings are ignored, detach and socket close release delivery', async () => {
	for (const running of [source.server, server]) {
		const id = await reset(); const a = await client(running, id); const invalid = await client(running, 'missing'); const malformed = await client(running, 42);
		try {
			const diagnostic = vi.spyOn(resources.logger, 'error');
			try {
				if (running === source.server) {
					await expect(invalid.command('ready', true)).rejects.toThrow('source background work failed');
				} else {
					await invalid.command('ready', true);
					await waitFor(() => expect(diagnostic).toHaveBeenCalledWith('reversi.operation-failed', expect.anything()));
				}
				expect((await snapshot(id)).row!.user1Ready).toBe(false);
				expect(a.events()).toHaveLength(0);
			} finally {
				diagnostic.mockRestore();
			}
			for (const body of [{ key: 'bogus', value: true }, { key: 'bw', value: '3' }, { key: 'map', value: [4] }, { key: 'timeLimitForEachTurn', value: -1 }, { key: 'loopedBoard', value: 1 }, null]) {
				await a.command('updateSettings', body);
			}
			await a.command('ready', 'true'); expect(a.events()).toHaveLength(0);
			await a.command('updateSettings', { key: 'isLlotheo', value: true }); await waitFor(() => expect(a.events()).toHaveLength(1));
			expect(invalid.events()).toHaveLength(0); expect(malformed.events()).toHaveLength(0);
			a.ws.send(JSON.stringify({ type: 'disconnect', body: { id: 'g' } }));
			await a.command('updateSettings', { key: 'bw', value: '2' }); expect(a.events()).toHaveLength(1);
			const b = await client(running, id, 'bob'); const c = await client(running, id, 'bob');
			try {
				await b.command('updateSettings', { key: 'bw', value: '2' });
				await waitFor(() => expect(c.events()).toHaveLength(1));
				expect(a.events()).toHaveLength(1);
				await new Promise<void>(resolve => {
 b.ws.once('close', () => resolve()); b.ws.close(); 
});
				await c.command('updateSettings', { key: 'bw', value: '1' });
				await waitFor(() => expect(c.events()).toHaveLength(2));
				expect(b.events()).toHaveLength(1);
				expect(a.events()).toHaveLength(1);
			} finally {
 b.ws.terminate(); c.ws.terminate(); 
}
		} finally {
			a.ws.terminate(); invalid.ws.terminate(); malformed.ws.terminate();
		}
	}
});

test('outdated cleanup strictly deletes old unstarted rows while retaining boundary, started rows and cache', async () => {
	const results = [];
	for (const mode of ['source', 'product']) {
		const fresh = await reset(); const old = fixedId(now - 600001); const boundary = fixedId(now - 600000); const started = fixedId(now - 600002);
		await resources.dataSource.getRepository(MiReversiGame).insert([
			{ id: old, user1Id: 'alice', user2Id: 'bob', isStarted: false, map, bw: 'random' },
			{ id: boundary, user1Id: 'alice', user2Id: 'bob', isStarted: false, map, bw: 'random' },
			{ id: started, user1Id: 'alice', user2Id: 'bob', isStarted: true, map, bw: 'random' },
		]);
		await resources.redis.setex(`reversi:game:cache:${old}`, 3600, 'retained');
		if (mode === 'source') {
			const gen = source.service.idService.gen; source.service.idService.gen = () => boundary;
			try {
				await source.service.cleanOutdatedGames();
			} finally {
				source.service.idService.gen = gen;
			}
		} else {
			await createReversiSetupStore(resources.dataSource.manager, resources.redis, { newId: () => boundary, background: () => {} }).cleanOutdatedGames(now);
		}
		const remaining = (await resources.dataSource.getRepository(MiReversiGame).find({ order: { id: 'ASC' } })).map(row => row.id);
		expect(remaining).toEqual([started, boundary, fresh].sort());
		results.push({ remaining, cache: await resources.redis.get(`reversi:game:cache:${old}`) });
	}
	expect(results[1]).toEqual(results[0]);
});

test('real three-second start delay remains attached after a participant disconnects', async () => {
	captureTimers = false;
	try {
		for (const running of [source.server, server]) {
			const id = await reset(); const a = await client(running, id); const b = await client(running, id, 'bob');
			try {
				await a.command('ready', true);
			await waitFor(async () => expect((await snapshot(id)).cached?.user1Ready).toBe(true)); const before = performance.now(); await b.command('ready', true);
			await waitFor(async () => expect((await snapshot(id)).cached?.user2Ready).toBe(true));
				await new Promise<void>(resolve => {
 b.ws.once('close', () => resolve()); b.ws.close(); 
});
				await new Promise(resolve => setTimeout(resolve, 2800));
				expect((await snapshot(id)).row!.isStarted).toBe(false);
				await waitFor(() => expect(a.events().some(event => event.type === 'started')).toBe(true));
				expect(performance.now() - before).toBeGreaterThanOrEqual(2950);
			} finally {
 a.ws.terminate(); b.ws.terminate(); 
}
		}
	} finally {
 captureTimers = true; 
}
});

test('process close cancels future starts and drains accepted command failures even with broken diagnostics', async () => {
	const id = await reset();
	const runtime = createReversiSetupStream(resources, database.config);
	runtime.command(id, 'alice', 'ready', true);
	await waitFor(async () => expect((await snapshot(id)).cached?.user1Ready).toBe(true));
	runtime.command(id, 'bob', 'ready', true);
	await waitFor(() => expect(timers).toHaveLength(1));
	await runtime.close();
	expect(timers).toHaveLength(0);
	expect((await snapshot(id)).row!.isStarted).toBe(false);
	runtime.command(id, 'alice', 'cancel', null);
	expect((await snapshot(id)).row).not.toBeNull();
	const diagnostic = vi.spyOn(resources.logger, 'error').mockImplementation(() => {
 throw Error('broken diagnostics'); 
});
	const failing = createReversiSetupStream(resources, database.config);
	try {
		failing.command('missing', 'alice', 'ready', true);
		await expect(failing.close()).resolves.toBeUndefined();
		expect(diagnostic).toHaveBeenCalled();
	} finally {
 diagnostic.mockRestore(); 
}
});

test('all six settings preserve the pinned value/event contract and remain cache-only before start', async () => {
	const results = [];
	for (const running of [source.server, server]) {
		const id = await reset({ noIrregularRules: true }); const a = await client(running, id); const b = await client(running, id, 'bob');
		try {
			await b.command('ready', true);
			await waitFor(async () => expect((await snapshot(id)).cached?.user2Ready).toBe(true));
			for (const [key, value] of [['map', ['----', '-wb-', '-bw-', '----']], ['bw', '1'], ['isLlotheo', true], ['canPutEverywhere', true], ['loopedBoard', true], ['timeLimitForEachTurn', 0.5]]) {
				await a.command('updateSettings', { key, value });
				await waitFor(async () => expect((await snapshot(id)).cached?.[key as string]).toEqual(value));
			}
			await waitFor(() => expect(a.events()).toHaveLength(7));
			const state = await snapshot(id);
			expect(state.row).toMatchObject({ map, bw: 'random', isLlotheo: false, canPutEverywhere: false, loopedBoard: false, timeLimitForEachTurn: 90 });
			expect(state.cached).toMatchObject({ map: ['----', '-wb-', '-bw-', '----'], bw: '1', isLlotheo: true, canPutEverywhere: true, loopedBoard: true, timeLimitForEachTurn: 0.5 });
			results.push({ state, events: a.events() });
		} finally {
 a.ws.terminate(); b.ws.terminate(); 
}
	}
	expect(results[1]).toEqual(results[0]);
});

test('a missing database row at start fails without fabricating a started game from stale cache', async () => {
	const results = [];
	for (const running of [source.server, server]) {
		const id = await reset(); const a = await client(running, id); const b = await client(running, id, 'bob');
		const diagnostic = vi.spyOn(resources.logger, 'error');
		try {
			await a.command('ready', true);
			await waitFor(async () => expect((await snapshot(id)).cached?.user1Ready).toBe(true));
			await b.command('ready', true);
			await waitFor(() => expect(timers).toHaveLength(1));
			await resources.dataSource.getRepository(MiReversiGame).delete(id);
			if (running === source.server) {
				await expect(tick()).rejects.toThrow('source background work failed');
			} else {
				await tick();
				await waitFor(() => expect(diagnostic).toHaveBeenCalledWith('reversi.operation-failed', expect.anything()));
			}
			const state = await snapshot(id);
			expect(state.row).toBeNull(); expect(state.cached.isStarted).toBe(false); expect(state.turnTimer).toBe(0);
			expect(a.events().some(event => ['started', 'ended'].includes(event.type))).toBe(false);
			results.push({ state, events: a.events() });
		} finally {
 diagnostic.mockRestore(); a.ws.terminate(); b.ws.terminate(); 
}
	}
	expect(results[1]).toEqual(results[0]);
});
