/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { MiAccessToken, MiBubbleGameRecord, MiEmoji, MiMeta, MiRole, MiRoleAssignment, MiUser } from 'backend-upstream/entities';
import { createBubbleGameSource, SourceBubbleError } from '../helpers/bubble-game-source.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { assertMigrationsApplied } from '../../src/platform/database/check-migrations.js';
import { assertSchemaMatches } from '../../src/platform/database/check-schema.js';
import { createLogger } from '../../src/platform/logger.js';
import { listenHttp, closeHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import type { Server } from 'node:http';
const now = 1800000000000;
const input = { score: 123, seed: String(now), logs: [[1, 2.5], [], [-2]], gameMode: 'normal', gameVersion: 7 };
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let productionApp: typeof app;
let server: Server;
let productionServer: Server;
let origin: string;
let productionOrigin: string;
let source: ReturnType<typeof createBubbleGameSource>;
let productionSource: typeof source;
const actor = { id: 'alice', isSuspended: false };
const token = 'alicenativetoken';
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('bubble-game-test', () => {}));
	await resources.dataSource.getRepository(MiMeta).insert({ id: 'singleton' });
	await resources.dataSource.getRepository(MiUser).insert([
		{ id: 'alice', username: 'Alice', usernameLower: 'alice', token, movedToUri: 'https://other.test/users/alice' },
		{ id: 'bob', username: 'Bob', usernameLower: 'bob', name: 'Bob', host: 'remote.test', emojis: ['smile'], isCat: true },
	]);
	await resources.dataSource.getRepository(MiEmoji).insert({ id: 'smile', name: 'smile', host: 'remote.test', originalUrl: 'https://remote.test/smile.png', publicUrl: 'https://cdn.test/smile.png' });
	await resources.dataSource.getRepository(MiRole).insert({ id: 'badge', name: 'Badge', description: '', updatedAt: new Date(now), lastUsedAt: new Date(now), asBadge: true, isPublic: true, displayOrder: 2 });
	await resources.dataSource.getRepository(MiRoleAssignment).insert({ id: 'assignment', roleId: 'badge', userId: 'alice' });
	await resources.dataSource.getRepository(MiAccessToken).insert([
		{ id: 'readtoken', userId: 'alice', token: 'accountreadtokenlong', hash: 'accountreadtokenlong', permission: ['read:account'] },
		{ id: 'writetoken', userId: 'alice', token: 'accountwritetokenlong', hash: 'accountwritetokenlong', permission: ['write:account'] },
	]);
	source = createBubbleGameSource(resources.dataSource.manager, resources.redis, { now: () => now, newId: () => 'sourcerecord' });
	productionSource = createBubbleGameSource(resources.dataSource.manager, resources.redis, { now: () => now, newId: () => 'sourcerecord', production: true, enableIpRateLimit: true });
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	vi.stubEnv('NODE_ENV', 'production');
	try {
		productionApp = createBackendHttpApp(resources, database.config);
	} finally {
		vi.unstubAllEnvs();
	}
	productionServer = await listenHttp(productionApp, { port: 0 });
	productionOrigin = `http://127.0.0.1:${(productionServer.address() as { port: number }).port}`;
});
afterAll(async () => {
	for (const item of [server, productionServer]) {
		if (item) {
			await closeHttp(item);
		}
	}
	for (const item of [app, productionApp]) {
		if (item) {
			await drainHttpAppWork(item);
		}
	}
	await resources?.close();
	await database?.close();
});

async function request(operation: string, value: object, bearer: string | null = token, base = origin, method = 'POST') {
	const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
	try {
		const response = await fetch(`${base}/api/bubble-game/${operation}${method === 'GET' ? '?' + new URLSearchParams(value as Record<string, string>) : ''}`, { method, headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, ...(method === 'GET' ? {} : { body: JSON.stringify(value) }) });
		const text = await response.text();
		return { status: response.status, body: text && response.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : undefined, headers: response.headers };
	} finally {
		clock.mockRestore();
	}
}

const records = () => resources.dataSource.getRepository(MiBubbleGameRecord);

async function reset() {
	await records().createQueryBuilder().delete().execute();
}

async function stored() {
	return (await records().find()).map(({ id: _id, user: _user, ...row }) => ({ ...row, seededAt: row.seededAt.toISOString() }));
}

async function outcome(work: () => Promise<unknown>) {
	try {
		return { result: await work() };
	} catch (error) {
		if (error instanceof SourceBubbleError) {
			return { error: { code: error.code, id: error.id }, status: error.status };
		}
		return { error: { code: 'INTERNAL_ERROR' }, status: 500 };
	}
}

const cases: [string, object][] = [
	['now', input], ['five-hours-exact', { ...input, seed: String(now - 18000000) }],
	['five-hours-inside', { ...input, seed: String(now - 17999999) }], ['too-old-one-ms', { ...input, seed: String(now - 18000001) }], ['future-one-ms', { ...input, seed: String(now + 1) }],
	['parseInt-suffix', { ...input, seed: `${now}suffix` }], ['parseInt-whitespace', { ...input, seed: `  ${now}` }],
	['invalid-date-db', { ...input, seed: 'NaN' }], ['out-of-date-range-db', { ...input, seed: '9'.repeat(1024) }],
	['empty-seed', { ...input, seed: '' }], ['too-long-seed', { ...input, seed: '1'.repeat(1025) }],
	['negative-score', { ...input, score: -1 }], ['float-score', { ...input, score: 1.5 }], ['int4-overflow-db', { ...input, score: 2147483648 }],
	['invalid-logs', { ...input, logs: [[1, '2']] }], ['missing-required', {}], ['empty-mode', { ...input, gameMode: '', logs: [], gameVersion: -1, score: 0 }], ['mode-128', { ...input, gameMode: 'x'.repeat(128) }], ['mode-129-db', { ...input, gameMode: 'x'.repeat(129) }],
];
for (const [id, value] of cases) {
	test(`normal listening HTTP/PG matches literal source and saved fields: ${id}`, async () => {
		await reset();
		const expected = await outcome(() => source.call('register', value, actor));
		const sourceRows = await stored();
		await reset();
		const actual = await request('register', value);
		expect(actual.status, JSON.stringify(actual.body)).toBe(expected.error ? expected.status : 204);
		if (expected.error) {
			expect(actual.body.error).toMatchObject(expected.error);
		}
		expect(await stored()).toEqual(sourceRows);
	});
}
test('auth, app scope, suspension and moved account match the literal gate', async () => {
	await reset();
	for (const sample of [
		{ bearer: null, user: null, permissions: undefined },
		{ bearer: 'accountreadtokenlong', user: actor, permissions: ['read:account'] },
		{ bearer: 'accountwritetokenlong', user: actor, permissions: ['write:account'] },
	] as const) {
		await reset();
		const expected = await outcome(() => source.call('register', input, sample.user, sample.permissions && [...sample.permissions]));
		await reset();
		const result = await request('register', input, sample.bearer);
		expect(result.status).toBe(expected.error ? expected.status : 204);
		if (expected.error) {
			expect(result.body.error).toMatchObject(expected.error);
		}
	}
	expect((await request('register', input, 'unknown')).body.error.code).toBe('AUTHENTICATION_FAILED');
	await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: true });
	try {
		const expected = await outcome(() => source.call('register', input, { ...actor, isSuspended: true }, ['read:account']));
		const actual = await request('register', input, 'accountreadtokenlong');
		expect(actual.status).toBe(expected.status);
		expect(actual.body.error).toMatchObject(expected.error!);
	} finally {
		await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false });
	}
});
test('ranking matches source by mode, strict seven-day cutoff, descending score and ten records without deduplication', async () => {
	await reset();
	const row = { seed: String(now), seededAt: new Date(now), userId: 'alice', logs: [], gameMode: 'normal', gameVersion: 1, isVerified: false };
	await records().insert([
		...Array.from({ length: 14 }, (_, i) => ({ ...row, id: `rank${i}`, score: i + 1, userId: i === 13 ? 'bob' : 'alice' })),
		{ ...row, id: 'cutoff', score: 100, seededAt: new Date(now - 604800000) },
		{ ...row, id: 'inside', score: 99, seededAt: new Date(now - 604799999) },
		{ ...row, id: 'future', score: 98, seededAt: new Date(now + 1), isVerified: true },
		{ ...row, id: 'othermode', score: 999, gameMode: 'other' },
	]);
	for (const gameMode of ['normal', 'other', 'unknown']) {
		const expected = await source.call('ranking', { gameMode });
		const actual = await request('ranking', { gameMode }, null);
		expect(actual.status).toBe(200);
		expect(actual.body.map((record: any) => ({ ...record, user: { id: record.user.id } }))).toEqual(expected);
	}
	const ranking = (await request('ranking', { gameMode: 'normal' }, null)).body;
	expect(ranking).toHaveLength(10);
	expect(ranking[0].id).toBe('inside');
	expect(ranking[1].id).toBe('future');
	expect(ranking[2].user).toMatchObject({ id: 'bob', name: 'Bob', username: 'Bob', host: 'remote.test', isCat: true, emojis: { smile: 'https://cdn.test/smile.png' }, avatarUrl: 'http://example.test/identicon/bob@remote.test', avatarDecorations: [], onlineStatus: 'unknown' });
	expect(ranking[3].user.badgeRoles).toEqual([{ name: 'Badge', iconUrl: null, displayOrder: 2 }]);
	expect(Object.keys(ranking[0]).sort()).toEqual(['id', 'score', 'user']);
});
test('ranking GET guest cache, authenticated GET and input/method handling', async () => {
	const guest = await request('ranking', { gameMode: 'normal' }, null, origin, 'GET');
	expect(guest.status).toBe(200);
	expect(guest.headers.get('cache-control')).toBe('public, max-age=60');
	for (const bearer of [token, 'accountreadtokenlong']) {
		const authenticated = await request('ranking', { gameMode: 'normal' }, bearer, origin, 'GET');
		expect(authenticated.status).toBe(200);
		expect(authenticated.headers.get('cache-control')).toBe('private, max-age=0, must-revalidate');
	}
	expect((await request('ranking', {}, null)).body.error.code).toBe('INVALID_PARAM');
	expect((await request('register', input, token, origin, 'GET')).status).toBe(405);
});

async function clearQuota(actorId = 'alice') {
	await resources.redis.del(`limit:${actorId}:bubble-game/register:min`, `limit:${actorId}:bubble-game/register`);
}

test('production short and hourly Redis limits match source including order before malformed input and scope', async () => {
	await reset();
	for (const variant of ['short', 'hourly'] as const) {
		await clearQuota();
		const sourceFirst = await outcome(() => productionSource.call('register', {}, actor, ['read:account']));
		expect(sourceFirst.error?.code).toBe('PERMISSION_DENIED');
		if (variant === 'hourly') {
			await resources.redis.del('limit:alice:bubble-game/register:min');
			for (let i = 0; i < 119; i++) {
				await productionSource.call('register', {}, actor).catch(() => {});
				await resources.redis.del('limit:alice:bubble-game/register:min');
			}
		}
		const expected = await outcome(() => productionSource.call('register', {}, actor));
		expect(expected.error?.code).toBe('RATE_LIMIT_EXCEEDED');
		await clearQuota();
		expect((await request('register', {}, 'accountreadtokenlong', productionOrigin)).body.error.code).toBe('PERMISSION_DENIED');
		if (variant === 'hourly') {
			await resources.redis.del('limit:alice:bubble-game/register:min');
			for (let i = 0; i < 119; i++) {
				await request('register', {}, token, productionOrigin);
				await resources.redis.del('limit:alice:bubble-game/register:min');
			}
		}
		const actual = await request('register', {}, token, productionOrigin);
		expect(actual.status).toBe(429);
		expect(actual.body.error).toMatchObject(expected.error!);
		expect(Number(actual.headers.get('retry-after'))).toBe(Math.max(Math.ceil((actual.body.error.info.resetMs - now) / 1000), 0));
	}
	expect(await records().count()).toBe(0);
});
test('production guest IP quota precedes credential rejection like the literal gate', async () => {
	const ip = '127.0.0.1';
	const hash = 'ip-' + BigInt(2130706433).toString(36);
	await clearQuota(hash);
	const expectedFirst = await outcome(() => productionSource.call('register', {}, null, undefined, 1, ip));
	const expectedSecond = await outcome(() => productionSource.call('register', {}, null, undefined, 1, ip));
	await clearQuota(hash);
	for (const expected of [expectedFirst, expectedSecond]) {
		const result = await request('register', {}, null, productionOrigin);
		expect(result.status).toBe(expected.status);
		expect(result.body.error).toMatchObject(expected.error!);
	}
});
test('production policy factor zero bypasses both windows, including an existing quota', async () => {
	await clearQuota();
	await request('register', {}, token, productionOrigin);
	await resources.dataSource.query('UPDATE meta SET policies = $1 WHERE id = $2', [JSON.stringify({ rateLimitFactor: 0 }), 'singleton']);
	try {
		for (let i = 0; i < 2; i++) {
			const expected = await outcome(() => productionSource.call('register', {}, actor, undefined, 0));
			const actual = await request('register', {}, token, productionOrigin);
			expect(actual.status).toBe(expected.status);
			expect(actual.body.error).toMatchObject(expected.error!);
		}
	} finally {
		await resources.dataSource.query('UPDATE meta SET policies = $1 WHERE id = $2', ['{}', 'singleton']);
		await clearQuota();
	}
});
test('Redis failure reaches the same internal-error boundary before writes', async () => {
	await reset();
	// This isolated Redis instance rejects MULTI without disconnecting runtime clients.
	await clearQuota();
	await resources.redis.call('ACL', 'SETUSER', 'default', '-multi');
	try {
		const expected = await outcome(() => productionSource.call('register', input, actor));
		const actual = await request('register', input, token, productionOrigin);
		expect(expected.error?.code).toBe('INTERNAL_ERROR');
		expect(actual.status).toBe(500);
		expect(actual.body.error.code).toBe('INTERNAL_ERROR');
		expect(await records().count()).toBe(0);
	} finally {
		await resources.redis.call('ACL', 'SETUSER', 'default', '+multi');
		await clearQuota();
	}
});
test('DB outage propagates for both endpoints and preserves rows; source and product fail equally', async () => {
	await reset();
	await resources.dataSource.query('ALTER TABLE bubble_game_record RENAME TO bubble_game_record_unavailable');
	try {
		for (const operation of ['register', 'ranking'] as const) {
			const expected = await outcome(() => source.call(operation, input, actor));
			const actual = await request(operation, input);
			expect(expected.error?.code).toBe('INTERNAL_ERROR');
			expect(actual.status).toBe(500);
			expect(actual.body.error.code).toBe('INTERNAL_ERROR');
		}
	} finally {
		await resources.dataSource.query('ALTER TABLE bubble_game_record_unavailable RENAME TO bubble_game_record');
	}
	expect(await records().count()).toBe(0);
});
test('migrations and schema stay aligned and upstream user cascade deletes records', async () => {
	await assertMigrationsApplied(database.config.database);
	await assertSchemaMatches(database.config.database);
	await reset();
	await request('register', input);
	expect(await records().count()).toBe(1);
	await resources.dataSource.getRepository(MiUser).delete('alice');
	expect(await records().count()).toBe(0);
});
