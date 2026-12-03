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
import { Serializer } from 'misskey-reversi';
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
	resources = await connectResources(database.config, createLogger('reversi-play-test'));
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

async function started(options: Partial<MiReversiGame> = {}, withCache = true) {
	const id = await reset({ isStarted: true, startedAt: new Date(now), black: 1, bw: '1', ...options });
	if (withCache) {
await source.service.get(id);
}
	await resources.redis.setex(`reversi:game:turnTimer:${id}:1`, 90, '');
	return id;
}

for (const withCache of [true, false]) {
	test(`legal put, wrong turn, duplicate and malformed WS commands; cache initially ${withCache}`, async () => {
		const results = [];
		for (const running of [source.server, server]) {
			const id = await started({}, withCache); const a = await client(running, id); const b = await client(running, id, 'bob');
			const outsider = await client(running, id, 'carol'); const guest = await client(running, id, null);
			try {
				for (const c of [b, outsider, guest]) {
await c.command('putStone', { pos: 19, id: 'wrong' });
}
				for (const body of [null, { pos: '19', id: 'bad' }, { pos: 19 }, { pos: 0, id: 'illegal' }]) {
await a.command('putStone', body);
}
				expect(a.events()).toHaveLength(0);
				await a.command('putStone', { pos: 19, id: 'first' });
				await waitFor(() => expect(a.events()).toHaveLength(1));
				await a.command('putStone', { pos: 19, id: 'first' });
				await waitFor(async () => expect(await resources.redis.exists(`reversi:game:turnTimer:${id}:0`)).toBe(1));
				const state = await snapshot(id);
				expect(state.row.logs).toEqual([]);
				expect(state.cached.logs).toEqual([[now, 1, 0, 19]]);
				expect(Serializer.restoreGame(state.cached).calcCrc32().toString()).toBe(state.cached.crc32);
				expect(await resources.redis.ttl(`reversi:game:turnTimer:${id}:0`)).toBeGreaterThan(85);
				expect(await resources.redis.exists(`reversi:game:turnTimer:${id}:1`)).toBe(1);
				results.push({ state, events: a.events() });
			} finally {
 a.ws.terminate(); b.ws.terminate(); outsider.ws.terminate(); guest.ws.terminate(); 
}
		}
		expect(results[1]).toEqual(results[0]);
	});
}

for (const black of [1, 2]) {
	for (const isLlotheo of [false, true]) {
		test(`terminal put saves winner, log and CRC; black=${black}, llotheo=${isLlotheo}`, async () => {
			const results = [];
			for (const running of [source.server, server]) {
				const id = await started({ map: ['bw-'], canPutEverywhere: true, black, isLlotheo });
				const a = await client(running, id, black === 1 ? 'alice' : 'bob');
				try {
					await a.command('putStone', { pos: 2, id: 'finish' });
					await waitFor(() => expect(a.events().at(-1)?.type).toBe('ended'));
					const state = await snapshot(id);
					expect(state.row.isEnded).toBe(true);
					expect(state.row.logs).toEqual([[now, 1, 0, 2]]);
					expect(state.row.winnerId).toBe((black === 1) !== isLlotheo ? 'alice' : 'bob');
					await a.command('putStone', { pos: 2, id: 'replay' });
					await a.command('claimTimeIsUp', null);
					expect(a.events()).toHaveLength(2);
					results.push({ state, events: a.events() });
				} finally {
 a.ws.terminate(); 
}
			}
			expect(results[1]).toEqual(results[0]);
		});
	}
}

for (const black of [1, 2]) {
	test(`timeout observes Redis expiry and a signed-in spectator can claim it; black=${black}`, async () => {
		const results = [];
		for (const running of [source.server, server]) {
			const id = await started({ black }); const a = await client(running, id, 'carol'); const guest = await client(running, id, null);
			try {
				await a.command('claimTimeIsUp', null);
				expect(a.events()).toHaveLength(0);
				await resources.redis.pexpire(`reversi:game:turnTimer:${id}:1`, 30);
				await waitFor(async () => expect(await resources.redis.exists(`reversi:game:turnTimer:${id}:1`)).toBe(0));
				await guest.command('claimTimeIsUp', null);
				expect(a.events()).toHaveLength(0);
				await a.command('claimTimeIsUp', null);
				await waitFor(() => expect(a.events()).toHaveLength(1));
				const state = await snapshot(id);
				expect(state.row).toMatchObject({ isEnded: true, timeoutUserId: black === 1 ? 'alice' : 'bob', winnerId: black === 1 ? 'bob' : 'alice' });
				await a.command('claimTimeIsUp', null);
				expect(a.events()).toHaveLength(1);
				results.push({ state, events: a.events() });
			} finally {
 a.ws.terminate(); guest.ws.terminate(); 
}
		}
		expect(results[1]).toEqual(results[0]);
	});
}

async function surrender(running: Server, gameId: string, actor: string) {
	const response = await fetch(`${origin(running)}/api/reversi/surrender`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token(actor)}` }, body: JSON.stringify({ gameId }) });
	return { status: response.status, body: response.status === 204 ? null : await response.json() };
}

for (const actor of ['alice', 'bob', 'carol']) {
	test(`surrender HTTP permissions, save, event and retry: ${actor}`, async () => {
		const results = [];
		for (const running of [source.server, server]) {
			const id = await started(); const a = await client(running, id);
			try {
				const response = await surrender(running, id, actor);
				if (actor !== 'carol') {
await waitFor(() => expect(a.events()).toHaveLength(1));
}
				const retry = await surrender(running, id, actor);
				const missing = await surrender(running, 'missing', actor);
				expect(response.status).toBe(actor === 'carol' ? 400 : 204);
				const state = await snapshot(id);
				if (actor !== 'carol') {
expect(state.row).toMatchObject({ isEnded: true, surrenderedUserId: actor, winnerId: actor === 'alice' ? 'bob' : 'alice' });
}
				results.push({ response, retry, missing, state, events: a.events() });
			} finally {
 a.ws.terminate(); 
}
		}
		expect(results[1]).toEqual(results[0]);
	});
}

test('losing active cache restores the last baked DB snapshot and does not recover unbaked moves', async () => {
	const results = [];
	for (const running of [source.server, server]) {
		const id = await started(); const a = await client(running, id);
		try {
			await a.command('putStone', { pos: 19, id: 'volatile' });
			await waitFor(async () => expect((await snapshot(id)).cached.logs).toHaveLength(1));
			await resources.redis.pexpire(`reversi:game:cache:${id}`, 30);
			await waitFor(async () => expect(await resources.redis.exists(`reversi:game:cache:${id}`)).toBe(0));
			await a.command('putStone', { pos: 19, id: 'after-loss' });
			await waitFor(() => expect(a.events()).toHaveLength(2));
			results.push({ state: await snapshot(id), events: a.events() });
		} finally {
 a.ws.terminate(); 
}
	}
	expect(results[1]).toEqual(results[0]);
});

test('a missing DB row at terminal put emits the accepted log but cannot fabricate an ended save', async () => {
	const results = [];
	for (const running of [source.server, server]) {
		const id = await started({ map: ['bw-'], canPutEverywhere: true }); const a = await client(running, id);
		const diagnostic = vi.spyOn(resources.logger, 'error');
		try {
			await resources.dataSource.getRepository(MiReversiGame).delete(id);
			if (running === source.server) {
				await expect(a.command('putStone', { pos: 2, id: 'failing' })).rejects.toThrow('source background work failed');
			} else {
				await a.command('putStone', { pos: 2, id: 'failing' });
				await waitFor(() => expect(diagnostic).toHaveBeenCalledWith('reversi.operation-failed', expect.anything()));
			}
			await waitFor(() => expect(a.events()).toHaveLength(1));
			const state = await snapshot(id);
			expect(state.row).toBeNull(); expect(state.cached.isEnded).toBe(false);
			expect(state.cached.logs).toHaveLength(1); expect(a.events()[0].type).toBe('log');
			results.push({ state, events: a.events() });
		} finally {
 diagnostic.mockRestore(); a.ws.terminate(); 
}
	}
	expect(results[1]).toEqual(results[0]);
});

test('surrender can end an unstarted game and ended validation precedes participant validation', async () => {
	const results = [];
	for (const running of [source.server, server]) {
		const id = await reset(); const a = await client(running, id);
		try {
			const response = await surrender(running, id, 'alice');
			await waitFor(() => expect(a.events()).toHaveLength(1));
			const outsider = await surrender(running, id, 'carol');
			expect(response.status).toBe(204);
			expect(outsider.body).toMatchObject({ error: { code: 'ALREADY_ENDED' } });
			results.push({ response, outsider, state: await snapshot(id), events: a.events() });
		} finally {
 a.ws.terminate(); 
}
	}
	expect(results[1]).toEqual(results[0]);
});
