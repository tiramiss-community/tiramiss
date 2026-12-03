/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { WebSocket } from 'ws';
import { MiUser, MiUserProfile, MiMeta, MiReversiGame, MiAccessToken } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { openPostingWebSocket } from '../../src/composition/posting-websocket.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp, registerHttpDrain } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { openReversiSource } from '../helpers/reversi-matchmaking-source.js';
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let source: Awaited<ReturnType<typeof openReversiSource>>;
let server: Server;
const userIds = ['alice', 'bob', 'carol'];
const token = (id: string) => id.padEnd(['read', 'write'].includes(id) ? 64 : 16, '0');
const now = Date.now();
beforeAll(async () => {
	database = await createTestDatabase(); await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('reversi-matchmaking-test'));
	await resources.dataSource.getRepository(MiMeta).insert({ id: 'singleton' });
	await resources.dataSource.getRepository(MiUser).insert(userIds.map(id => ({ id, username: id, usernameLower: id, name: id, token: token(id) })));
	await resources.dataSource.getRepository(MiUserProfile).insert(userIds.map(userId => ({ userId })));
	app = createBackendHttpApp(resources, database.config); server = await listenHttp(app, { port: 0 });
	const streaming = await openPostingWebSocket(server, resources, database.config, error => {
		throw error;
	});
	registerHttpDrain(server, streaming.close);
	source = await openReversiSource(resources.dataSource, resources.redis, database.config);
});
afterAll(async () => {
	vi.restoreAllMocks();
	await source?.close();
	if (server) {
		await closeHttp(server);
	}
	if (app) {
		await drainHttpAppWork(app);
	}
	await resources?.close(); await database?.close();
});

function origin(server: Server) {
	return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

async function request(server: Server, endpoint: string, input: object, actor: string | null = 'alice') {
	const response = await fetch(`${origin(server)}/api/reversi/${endpoint}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(actor ? { Authorization: `Bearer ${token(actor)}` } : {}) }, body: JSON.stringify(input) });
	const body = response.status === 204 ? null : await response.json();
	return { status: response.status, body };
}

function normalize(value: any): any {
	if (Array.isArray(value)) {
		return value.map(normalize);
	}
	if (value && typeof value === 'object') {
		if (value.username && value.id) {
			return { id: value.id, username: value.username, name: value.name };
		}
		if (value.error) {
			return { error: { code: value.error.code } };
		}
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
			['user', 'user1', 'user2', 'winner'].includes(key) && item ? { id: (item as any).id, name: (item as any).name, username: (item as any).username } :
				key === 'id' && typeof item === 'string' && !userIds.includes(item) ? '<game>' : normalize(item)]));
	}
	return value;
}

async function client(server: Server, actor: string | null = 'alice', id = 'r') {
	const ws = new WebSocket(`${origin(server).replace('http:', 'ws:')}/streaming${actor ? `?i=${token(actor)}` : ''}`);
	const messages: any[] = [];
	ws.on('message', data => messages.push(JSON.parse(data.toString())));
	await new Promise<void>((resolve, reject) => {
		ws.once('open', resolve); ws.once('error', reject);
	});
	ws.send(JSON.stringify({ type: 'connect', body: { id, channel: 'reversi', pong: true } }));
	return { ws, messages };
}

async function reset() {
	await resources.dataSource.getRepository(MiReversiGame).createQueryBuilder().delete().execute();
	const keys = await resources.redis.keys(`${database.config.redis.keyPrefix}reversi:*`);
	if (keys.length) {
		await resources.redis.del(...keys.map(key => key.slice(database.config.redis.keyPrefix!.length)));
	}
}

async function snapshot() {
	const rows = await resources.dataSource.getRepository(MiReversiGame).find({ order: { id: 'ASC' } });
	const caches = [];
	for (const row of rows) {
		await vi.waitFor(async () => expect(await resources.redis.exists(`reversi:game:cache:${row.id}`)).toBe(1));
		const key = `reversi:game:cache:${row.id}`;
		const cache = JSON.parse((await resources.redis.get(key))!);
		expect(await resources.redis.ttl(key)).toBeGreaterThan(3590);
		caches.push({
			user1: cache.user1.id, user2: cache.user2.id, user1Name: cache.user1.name, user2Name: cache.user2.name,
			startedAt: cache.startedAt, map: cache.map, noIrregularRules: cache.noIrregularRules
		});
	}
	return {
		rows: normalize(rows.map(({ user1: _u1, user2: _u2, ...row }) => row)), caches,
		waiting: await resources.redis.zrange('reversi:matchAny', 0, -1, 'WITHSCORES'),
		invitations: await Promise.all(userIds.map(id => resources.redis.zrange(`reversi:matchSpecific:${id}`, 0, -1, 'WITHSCORES'))),
	};
}

const scenarios = ['specific-invite-accept', 'random-match-rules', 'incoming-priority', 'duplicate-and-multiple', 'expired-invite', 'freshness-boundary', 'cancel-specific', 'cancel-random', 'cancel-after-match', 'invalid-target', 'newest-waiter', 'expiry-nx', 'stale-and-multiple-invitations'] as const;
test.each(scenarios)('literal pinned source vs normal HTTP/PG/Redis/WS: %s', async scenario => {
	vi.spyOn(Date, 'now').mockReturnValue(now);
	const results = [];
	try {
		for (const running of [source.server, server]) {
			await reset();
			const clients = await Promise.all(userIds.map(id => client(running, id)));
			try {
				await vi.waitFor(() => expect(clients.every(client => client.messages.some(message => message.type === 'connected'))).toBe(true));
				const responses: unknown[] = [];
				const call = async (endpoint: string, input: object, actor = 'alice') => {
					const result = await request(running, endpoint, input, actor); responses.push(result); return result;
				};
				switch (scenario) {
					case 'specific-invite-accept':
						await call('match', { userId: 'bob', noIrregularRules: true });
						await call('invitations', {}, 'bob');
						await call('match', { userId: 'alice', noIrregularRules: true }, 'bob'); break;
					case 'random-match-rules':
						await call('match', { noIrregularRules: true }); await call('match', {}, 'bob'); break;
					case 'incoming-priority':
						await call('match', {}, 'carol'); await call('match', { userId: 'bob' }); await call('match', { noIrregularRules: true }, 'bob'); break;
					case 'duplicate-and-multiple':
						await call('match', { userId: 'bob' }); await call('match', { userId: 'alice' }, 'bob');
						await call('match', { userId: 'bob' }); await call('match', {}, 'bob'); await call('match', { userId: 'bob', multiple: true }); await call('match', { userId: 'alice', multiple: true }, 'bob'); break;
					case 'expired-invite':
						await resources.redis.zadd('reversi:matchSpecific:bob', now - 20001, 'alice');
						await call('invitations', {}, 'bob'); await call('match', { userId: 'alice' }, 'bob'); break;
					case 'freshness-boundary':
						await resources.redis.zadd('reversi:matchSpecific:bob', now - 20000, 'alice');
						await call('invitations', {}, 'bob'); await call('match', {}, 'bob'); break;
					case 'cancel-specific':
						await call('match', { userId: 'bob' }); await call('cancel-match', { userId: 'bob' });
						await call('invitations', {}, 'bob'); await call('match', { userId: 'alice' }, 'bob'); break;
					case 'cancel-random':
						await call('match', {}); await call('match', { noIrregularRules: true });
						await call('cancel-match', {}); await call('match', {}, 'bob'); break;
					case 'cancel-after-match':
						await call('match', {}); await call('match', {}, 'bob'); await call('cancel-match', {}); await call('match', {}); break;
					case 'invalid-target':
						await call('match', { userId: 'alice' }); await call('match', { userId: 'missing' }); await call('match', { userId: 'bad-id' }); break;
					case 'newest-waiter':
						await resources.redis.zadd('reversi:matchAny', now - 10, 'alice', now, 'carol:noIrregularRules'); await call('match', {}, 'bob'); break;
					case 'stale-and-multiple-invitations':
						await resources.redis.zadd('reversi:matchSpecific:bob', now, 'gone', now - 1, 'carol', now - 2, 'alice');
						await call('invitations', {}, 'bob'); break;
					case 'expiry-nx':
						await call('match', { userId: 'bob' }); await resources.redis.expire('reversi:matchSpecific:bob', 30);
						await call('match', { userId: 'bob' }); expect(await resources.redis.ttl('reversi:matchSpecific:bob')).toBeLessThanOrEqual(30);
						await call('match', {}); await resources.redis.expire('reversi:matchAny', 5); await call('match', {});
						expect(await resources.redis.ttl('reversi:matchAny')).toBeLessThanOrEqual(5); break;
				}
				await source.idle(); await drainHttpAppWork(app);
				// Wait for every expected channel event before inspecting payloads.
				const expectedEvents = {
					'specific-invite-accept': 2, 'random-match-rules': 1, 'incoming-priority': 2,
					'duplicate-and-multiple': 4, 'expired-invite': 1, 'freshness-boundary': 1,
					'cancel-specific': 2, 'cancel-random': 0, 'cancel-after-match': 1,
					'invalid-target': 0, 'newest-waiter': 1, 'expiry-nx': 2, 'stale-and-multiple-invitations': 0,
				}[scenario];
				await vi.waitFor(() => expect(clients.flatMap(client => client.messages).filter(message => message.type === 'channel')).toHaveLength(expectedEvents));
				results.push(normalize({ responses, state: await snapshot(), events: clients.map(client => client.messages.filter(message => message.type === 'channel')) }));
			} finally {
				await Promise.all(clients.map(client => new Promise<void>(resolve => {
					client.ws.once('close', () => resolve()); client.ws.close();
				})));
			}
		}
		expect(results[1]).toEqual(results[0]);
	} finally {
		vi.restoreAllMocks();
	}
});

test('cancel after Redis selection retains the pinned non-atomic race outcome', async () => {
	vi.spyOn(Date, 'now').mockReturnValue(now);
	const results = [];
	try {
		for (const running of [source.server, server]) {
			await reset(); await request(running, 'match', {});
			let selected!: () => void;
			let release!: () => void;
			const selection = new Promise<void>(resolve => {
				selected = resolve;
			});
			const gate = new Promise<void>(resolve => {
				release = resolve;
			});
			const original = resources.redis.zrange.bind(resources.redis);
			const spy = vi.spyOn(resources.redis, 'zrange').mockImplementation(async (...args: any[]) => {
				const value = await (original as any)(...args);
				if (args[0] === 'reversi:matchAny') {
					selected(); await gate;
				}
				return value;
			});
			try {
				const match = request(running, 'match', {}, 'bob');
				await selection; await request(running, 'cancel-match', {}); release();
				const result = await match;
				expect(result.status).toBe(200);
				results.push(normalize(result));
			} finally {
				release(); spy.mockRestore();
			}
		}
		expect(results[1]).toEqual(results[0]);
	} finally {
		vi.restoreAllMocks();
	}
});

test('normal authentication, scope and suspension gates precede matchmaking writes', async () => {
	await reset();
	for (const endpoint of ['match', 'cancel-match', 'invitations']) {
		expect((await request(server, endpoint, {}, null)).status).toBe(401);
		expect((await request(server, endpoint, {}, 'invalid')).status).toBe(401);
	}
	await resources.dataSource.getRepository(MiAccessToken).insert([
		{ id: 'readtoken', userId: 'alice', token: token('read'), hash: token('read'), permission: ['read:account'] },
		{ id: 'writetoken', userId: 'alice', token: token('write'), hash: token('write'), permission: ['write:account'] },
	]);
	expect((await request(server, 'match', {}, 'read')).status).toBe(403);
	expect((await request(server, 'cancel-match', {}, 'read')).status).toBe(403);
	expect((await request(server, 'invitations', {}, 'write')).status).toBe(403);
	expect((await request(server, 'invitations', {}, 'read')).status).toBe(200);
	await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: true });
	try {
		expect((await request(server, 'match', {})).status).toBe(403);
	} finally {
		await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false });
	}
	expect(await resources.redis.zcard('reversi:matchAny')).toBe(0);
});

test('normal reversi channel isolates users, denies guests and detaches on disconnect and socket close', async () => {
	await reset();
	const alice = await client(server);
	const bob = await client(server, 'bob');
	const guest = await client(server, null);
	try {
		await vi.waitFor(() => expect(alice.messages).toContainEqual({ type: 'connected', body: { id: 'r' } }));
		await vi.waitFor(() => expect(bob.messages).toContainEqual({ type: 'connected', body: { id: 'r' } }));
		await request(server, 'match', { userId: 'alice' }, 'carol');
		await vi.waitFor(() => expect(alice.messages.some(message => message.body?.type === 'invited')).toBe(true));
		expect(bob.messages.filter(message => message.type === 'channel')).toHaveLength(0);
		alice.ws.send(JSON.stringify({ type: 'disconnect', body: { id: 'r' } }));
		// The following connect ack proves the preceding disconnect was processed.
		alice.ws.send(JSON.stringify({ type: 'connect', body: { id: 'main', channel: 'main', pong: true } }));
		await vi.waitFor(() => expect(alice.messages).toContainEqual({ type: 'connected', body: { id: 'main' } }));
		await request(server, 'match', { userId: 'alice' }, 'bob');
		await drainHttpAppWork(app);
		await resources.redis.publish('example.test', JSON.stringify({ channel: 'broadcast', message: { type: 'barrier', body: {} } }));
		await vi.waitFor(() => expect(guest.messages.some(message => message.type === 'barrier')).toBe(true));
		await vi.waitFor(() => expect(alice.messages.some(message => message.type === 'barrier')).toBe(true));
		expect(alice.messages.filter(message => message.type === 'channel')).toHaveLength(1);
		expect(guest.messages.filter(message => message.type === 'channel' || message.type === 'connected')).toHaveLength(0);
		await new Promise<void>(resolve => {
			alice.ws.once('close', () => resolve()); alice.ws.close();
		});
		const fresh = await client(server);
		try {
			await vi.waitFor(() => expect(fresh.messages.some(message => message.type === 'connected')).toBe(true));
			await request(server, 'match', { userId: 'alice' }, 'bob');
			await vi.waitFor(() => expect(fresh.messages.filter(message => message.type === 'channel')).toHaveLength(1));
			expect(alice.messages.filter(message => message.type === 'channel')).toHaveLength(1);
		} finally {
			fresh.ws.terminate();
		}
	} finally {
		alice.ws.terminate(); bob.ws.terminate(); guest.ws.terminate();
	}
});

test('accepted matches survive cache/publication failures and throwing diagnostics during drain', async () => {
	await reset();
	await request(server, 'match', {});
	const cache = vi.spyOn(resources.redis, 'setex').mockRejectedValue(new Error('cache unavailable'));
	const publication = vi.spyOn(resources.postingStream, 'reversi').mockRejectedValue(new Error('publisher unavailable'));
	const diagnostic = vi.spyOn(resources.logger, 'error').mockImplementation(() => {
		throw new Error('diagnostic unavailable');
	});
	try {
		const response = await request(server, 'match', {}, 'bob');
		expect(response.status).toBe(200);
		await expect(drainHttpAppWork(app)).resolves.toBeUndefined();
		expect(await resources.dataSource.getRepository(MiReversiGame).count()).toBe(1);
		expect(diagnostic).toHaveBeenCalledWith('reversi.cache-write-failed', expect.anything());
		expect(diagnostic).toHaveBeenCalledWith('reversi.publish-failed', expect.anything());
	} finally {
		cache.mockRestore(); publication.mockRestore(); diagnostic.mockRestore();
	}
});
