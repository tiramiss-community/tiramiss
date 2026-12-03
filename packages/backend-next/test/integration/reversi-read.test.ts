/*
	* SPDX-FileCopyrightText: syuilo and misskey-project
		* SPDX-License-Identifier: AGPL-3.0-only
			*/
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { sourceOnlineStatus } from '../helpers/public-status-source.js';
import { deferred } from '../helpers/remote-peer.js';
import { MiReversiGame, MiUser, MiMeta, MiAccessToken, MiEmoji } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { assertMigrationsApplied } from '../../src/platform/database/check-migrations.js';
import { assertSchemaMatches } from '../../src/platform/database/check-schema.js';
import { createTestLogger as createLogger } from '../helpers/logger.js';
import { listenHttp, closeHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import type { Server } from 'node:http';
const directory = new URL('../../../../docs/superpowers/compatibility/reversi-read/', import.meta.url);
const corpus = JSON.parse(readFileSync(new URL('corpus.json', directory), 'utf8')) as {
	users: { id: string; username: string; usernameLower: string; host: null; name: string; lastActiveDate: string; updatedAt: string }[];
	rows: (Omit<MiReversiGame, 'user1' | 'user2' | 'startedAt' | 'endedAt'> & { startedAt: string | null; endedAt: string | null })[];
	emojiNames: string[]; emojiRows: { id: string; name: string; host: string | null; originalUrl: string; publicUrl: string }[];
	cases: { id: string; endpoint: string; input: object; actor?: string; cache?: boolean; cacheWithoutUsers?: boolean }[];
};
const source = JSON.parse(readFileSync(new URL('observations.json', directory), 'utf8')) as { emojiCases: { id: string; result: Record<string, string> }[]; cases: { id: string; result?: unknown; error?: { code: string; message?: string; id?: string } }[] };
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let origin: string;
const diagnostics: string[] = [];
const key = `reversi:game:cache:${corpus.rows[0].id}`;
const token = (id: string) => id;
beforeAll(async () => {
	database = await createTestDatabase(); await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('reversi-read-test', line => {
		diagnostics.push(line);
	}));
	await resources.dataSource.getRepository(MiMeta).insert({ id: 'singleton' });
	await resources.dataSource.getRepository(MiUser).insert(corpus.users.map(user => ({ ...user, token: token(user.id), lastActiveDate: new Date(user.lastActiveDate), updatedAt: new Date(user.updatedAt) })));
	await resources.dataSource.getRepository(MiReversiGame).insert(corpus.rows.map(row => ({ ...row, startedAt: row.startedAt && new Date(row.startedAt), endedAt: row.endedAt && new Date(row.endedAt) })));
	app = createBackendHttpApp(resources, database.config); server = await listenHttp(app, { port: 0 });
	origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	if (app) {
		await drainHttpAppWork(app);
	}
	if (resources) {
		await resources.redis.del(...corpus.rows.map(row => `reversi:game:cache:${row.id}`));
		await resources.close();
	}
	await database?.close();
});

async function request(endpoint: string, input: object, bearer?: string) {
	const response = await fetch(`${origin}/api/reversi/${endpoint}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(input) });
	return { status: response.status, body: await response.json() };
}

function identity(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(identity);
	}
	if (value && typeof value === 'object') {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, ['user1', 'user2', 'winner'].includes(key) && item ? { id: item.id, username: item.username, name: item.name } : identity(item)]));
	}
	return value;
}

async function seedCache(withoutUsers = false) {
	const row = await resources.dataSource.getRepository(MiReversiGame).findOneOrFail({ where: { id: corpus.rows[0].id }, relations: { user1: true, user2: true } });
	row.crc32 = 'cached'; row.startedAt = new Date('2026-02-03T04:05:06.789Z');
	if (withoutUsers) {
		row.user1 = null; row.user2 = null;
	} else {
		row.user1!.name = 'Cached Alice'; row.user1!.lastActiveDate = new Date('2020-01-01');
	}
	await resources.redis.setex(key, 3600, JSON.stringify(row));
}

for (const c of corpus.cases) {
	test(`listening HTTP/PG/Redis matches imported fixed-source observation: ${c.id}`, async () => {
		await resources.redis.del(key);
		if (c.cache || c.cacheWithoutUsers) {
			await seedCache(c.cacheWithoutUsers);
		}
		const expected = source.cases.find(row => row.id === c.id)!;
		const { status, body } = await request(c.endpoint, c.input, c.actor ? token(c.actor) : undefined);
		await drainHttpAppWork(app);
		if (expected.error) {
			expect(status).toBe(expected.error.code === 'INTERNAL_ERROR' ? 500 : 400);
			expect(body.error.code).toBe(expected.error.code);
			if (expected.error.id) {
				expect(body.error).toMatchObject(expected.error);
			}
		} else {
			expect(status, JSON.stringify(body)).toBe(200);
			expect(identity(body)).toEqual(expected.result);
			if (c.endpoint === 'games') {
				for (const game of body) {
					expect(game.user1).toMatchObject({ host: null, isBot: false, isCat: false, emojis: {}, avatarDecorations: [], badgeRoles: [] });
					expect(game).not.toHaveProperty('logs'); expect(game).not.toHaveProperty('crc32');
				}
			}
			if (c.cache) {
				expect(await resources.redis.ttl(key)).toBeGreaterThan(3500);
			}
		}
	});
}
test('cache hit revives timestamps and keeps participant snapshot while list reads current DB users', async () => {
	await seedCache();
	const show = await request('show-game', { gameId: corpus.rows[0].id });
	expect(show.body).toMatchObject({ startedAt: '2026-02-03T04:05:06.789Z', user1: { name: 'Cached Alice', onlineStatus: 'offline' }, user2: { name: 'Bob' } });
	const list = await request('games', {});
	expect(list.body.find((row: { id: string }) => row.id === corpus.rows[0].id).user1.name).toBe('Alice');
});
test('participant onlineStatus matches the pinned user packer in game lists, detail and cached detail', async () => {
	const { id, user1Id } = corpus.rows[0];
	const users = resources.dataSource.getRepository(MiUser);
	const now = Date.UTC(2026, 9, 1);
	const before = await users.findOneByOrFail({ id: user1Id });
	const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
	try {
		for (const [age, hidden] of [[599999, false], [600000, false], [259199999, false], [259200000, false], [0, true], [null, false]] as const) {
			const facts = { lastActiveDate: age === null ? null : new Date(now - age), hideOnlineStatus: hidden };
			const expected = sourceOnlineStatus(facts, now);
			await users.update(user1Id, facts);
			await resources.redis.del(key);
			const list = await request('games', {});
			expect(list.status).toBe(200);
			expect(list.body.find((game: { id: string }) => game.id === id).user1.onlineStatus).toBe(expected);
			const detail = await request('show-game', { gameId: id });
			expect(detail.status).toBe(200);
			expect(detail.body.user1.onlineStatus).toBe(expected);
			await drainHttpAppWork(app);
			expect(await resources.redis.exists(key)).toBe(1);
			// Replace the persisted state so the second read can only match via the cached participant.
			await users.update(user1Id, { lastActiveDate: new Date(now), hideOnlineStatus: expected === 'online' });
			const cached = await request('show-game', { gameId: id });
			expect(cached.status).toBe(200);
			expect(cached.body.user1.onlineStatus).toBe(expected);
		}
	} finally {
		clock.mockRestore();
		await users.update(user1Id, { lastActiveDate: before.lastActiveDate, hideOnlineStatus: before.hideOnlineStatus });
		await resources.redis.del(key);
	}
});
test('matching CRC of cache-only detached row does not require any participant or Meta rows', async () => {
	const detached = { ...corpus.rows[0], id: 'detached', user1Id: 'missing1', user2Id: 'missing2', crc32: 'match' };
	await resources.redis.setex('reversi:game:cache:detached', 3600, JSON.stringify(detached));
	try {
		expect(await request('verify', { gameId: 'detached', crc32: 'match' })).toEqual({ status: 200, body: { desynced: false } });
	} finally {
		await resources.redis.del('reversi:game:cache:detached');
	}
});
test('DB cache fill uses one-hour TTL and a failed cache write keeps the successful read', async () => {
	await resources.redis.del(key);
	expect((await request('show-game', { gameId: corpus.rows[0].id })).status).toBe(200);
	await drainHttpAppWork(app); expect(await resources.redis.ttl(key)).toBeGreaterThan(3500);
	await resources.redis.del(key);
	const failure = vi.spyOn(resources.redis, 'setex').mockRejectedValueOnce(Error('injected cache write failure'));
	try {
		expect((await request('show-game', { gameId: corpus.rows[0].id })).status).toBe(200);
		await drainHttpAppWork(app); expect(diagnostics.some(line => line.includes('reversi.cache-write-failed'))).toBe(true);
	} finally {
		failure.mockRestore();
	}
});

test('throwing cache diagnostics preserve the response and let shutdown drain finish', async () => {
	await resources.redis.del(key);
	const { promise: release, resolve: releaseWrite } = deferred();
	const failure = vi.spyOn(resources.redis, 'setex').mockImplementationOnce(async () => {
		await release;
		throw Error('injected cache write failure');
	});
	const original = resources.logger.error.bind(resources.logger);
	const diagnostic = vi.spyOn(resources.logger, 'error').mockImplementation((event, detail) => {
		if (event === 'reversi.cache-write-failed') {
			throw Error('injected diagnostic failure');
		}
		original(event, detail);
	});
	try {
		const response = await request('show-game', { gameId: corpus.rows[0].id });
		expect(response.status).toBe(200);
		expect(response.body.id).toBe(corpus.rows[0].id);
		const drain = drainHttpAppWork(app);
		releaseWrite();
		await expect(drain).resolves.toBeUndefined();
		expect(diagnostic).toHaveBeenCalledWith('reversi.cache-write-failed', expect.objectContaining({ gameId: corpus.rows[0].id }));
	} finally {
		releaseWrite();
		try {
			await drainHttpAppWork(app);
		} finally {
			failure.mockRestore();
			diagnostic.mockRestore();
		}
	}
});

test('cache lookup errors and corrupt cached JSON remain internal errors', async () => {
	const failure = vi.spyOn(resources.redis, 'get').mockRejectedValueOnce(Error('injected Redis read failure'));
	try {
		expect((await request('show-game', { gameId: corpus.rows[0].id })).body.error.code).toBe('INTERNAL_ERROR');
	} finally {
		failure.mockRestore();
	}
	await resources.redis.setex(key, 3600, '{bad');
	expect((await request('show-game', { gameId: corpus.rows[0].id })).status).toBe(500);
	await resources.redis.del(key);
});
test('all three endpoints are public, accept scopeless apps and suspended users, reject invalid tokens and GET', async () => {
	await resources.dataSource.getRepository(MiAccessToken).insert({ id: 'reversiapp', token: 'reversi-app', hash: 'reversi-app', userId: corpus.users[0].id, permission: [] });
	await resources.dataSource.getRepository(MiUser).update(corpus.users[0].id, { isSuspended: true });
	try {
		for (const [endpoint, input] of [['games', {}], ['show-game', { gameId: corpus.rows[0].id }], ['verify', { gameId: corpus.rows[0].id, crc32: '1234' }]] as const) {
			expect((await request(endpoint, input, 'reversi-app')).status).toBe(200);
			expect((await request(endpoint, input, 'invalid-token')).body.error.code).toBe('AUTHENTICATION_FAILED');
			expect((await fetch(`${origin}/api/reversi/${endpoint}`)).status).toBe(405);
		}
	} finally {
		await resources.dataSource.getRepository(MiUser).update(corpus.users[0].id, { isSuspended: false });
	}
});
test('upstream game metadata matches migration/schema and read APIs preserve every stored field', async () => {
	await assertMigrationsApplied(database.config.database); await assertSchemaMatches(database.config.database);
	const rows = await resources.dataSource.getRepository(MiReversiGame).find({ order: { id: 'ASC' } });
	expect(JSON.parse(JSON.stringify(rows))).toEqual(corpus.rows);
});

test('participants with no profile emoji do not read remote host emoji catalogs', async () => {
	await resources.dataSource.getRepository(MiUser).update(corpus.users[0].id, { host: 'remote.test', emojis: [] });
	const find = vi.spyOn(resources.dataSource.getRepository(MiEmoji), 'findBy');
	try {
		expect((await request('games', {})).status).toBe(200);
		expect(find).not.toHaveBeenCalled();
	} finally {
		find.mockRestore();
		await resources.dataSource.getRepository(MiUser).update(corpus.users[0].id, { host: null });
	}
});
test('profile emoji reads only requested names/hosts and matches fixed CustomEmoji methods', async () => {
	const repository = resources.dataSource.getRepository(MiEmoji);
	await repository.insert(corpus.emojiRows);
	await resources.dataSource.getRepository(MiUser).update(corpus.users[0].id, { host: 'remote.test', emojis: corpus.emojiNames });
	await resources.redis.del(key);
	const fetched: string[] = [];
	const original = repository.findBy.bind(repository);
	const find = vi.spyOn(repository, 'findBy').mockImplementation(async where => {
		const rows = await original(where); fetched.push(...rows.map(row => row.id)); return rows;
	});
	try {
		const show = await request('show-game', { gameId: corpus.rows[0].id });
		expect(show.status).toBe(200);
		expect(show.body.user1.emojis).toEqual(source.emojiCases.find(row => row.id === 'profile-explicit-host')!.result);
		expect(show.body.user1.emojis).toHaveProperty('empty', '');
		expect(show.body.user1.emojis).not.toHaveProperty('missing');
		expect(fetched.sort()).toEqual(['emoji-empty', 'emoji-party', 'emoji-star']);
		fetched.length = 0;
		const cached = await request('show-game', { gameId: corpus.rows[0].id });
		expect(cached.body.user1.emojis).toEqual(show.body.user1.emojis);
		expect(fetched.sort()).toEqual(['emoji-empty', 'emoji-party', 'emoji-star']);
		fetched.length = 0;
		const list = await request('games', {});
		expect(list.body.find((row: { id: string }) => row.id === corpus.rows[0].id).user1.emojis).toEqual(show.body.user1.emojis);
		expect(fetched.sort()).toEqual(['emoji-empty', 'emoji-party', 'emoji-star']);
	} finally {
		find.mockRestore();
		await resources.dataSource.getRepository(MiUser).update(corpus.users[0].id, { host: null, emojis: [] });
		await repository.delete(corpus.emojiRows.map(row => row.id));
		await resources.redis.del(key);
	}
});
