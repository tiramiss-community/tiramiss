/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { Redis } from 'ioredis';
import { startTestHttpApp, startTestRuntime } from '../helpers/runtime.js';
import { createDisposableRedis } from '../helpers/disposable-redis.js';
import type { RuntimeResources, TestHttpApp, TestRuntime } from '../helpers/runtime.js';

let runtime: TestRuntime;
let disposableRedis: ReturnType<typeof createDisposableRedis>;
let resources: RuntimeResources;
let http: TestHttpApp;
let otherRedis: Redis;
let pubsubRedis: Redis;
const notifications: { type: string; body: { after: { name: string | null } } }[] = [];
let histories: unknown[];
const post = (name: string, input: unknown = {}) => fetch(`${http.url}/api/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
const bind = () => vi.stubEnv('BACKEND_NEXT_TEST_RESET_TARGET', JSON.stringify({
	database: { host: runtime.config.database.host, port: runtime.config.database.port, database: runtime.config.database.database },
	redis: { host: runtime.config.redis.host, port: runtime.config.redis.port, db: runtime.config.redis.db ?? 0 },
	pubsub: { host: runtime.config.redisForPubsub.host, port: runtime.config.redisForPubsub.port, db: runtime.config.redisForPubsub.db ?? 0, topic: new URL(runtime.config.url).host },
}));
const stored = () => resources.dataSource.query('SELECT * FROM ONLY public.reset_sentinel');
const history = () => resources.dataSource.query('SELECT \'public\' AS schema, * FROM public.migrations UNION ALL SELECT \'backend_internal\' AS schema, * FROM backend_internal.migrations ORDER BY schema, id');

beforeAll(async () => {
	// Started before the migration, which gives it time to accept the connection: the helper does not wait for it.
	disposableRedis = createDisposableRedis();
	runtime = await startTestRuntime({
		beforeConnect: config => {
			Object.assign(config.redis, { host: disposableRedis.host, port: disposableRedis.port });
			config.redisForPubsub = { ...config.redis, db: 2 };
		},
	});
	resources = runtime.resources;
	await resources.dataSource.query('CREATE TABLE public.reset_sentinel (id integer PRIMARY KEY)');
	await resources.dataSource.query('CREATE TABLE backend_internal.reset_sentinel (id integer PRIMARY KEY)');
	await resources.dataSource.query('CREATE SCHEMA unrelated');
	await resources.dataSource.query('CREATE TABLE unrelated.keep (id integer PRIMARY KEY)');
	await resources.dataSource.query('INSERT INTO unrelated.keep VALUES (1)');
	await resources.dataSource.query('CREATE TABLE unrelated.inherited () INHERITS (public.reset_sentinel)');
	await resources.dataSource.query('INSERT INTO unrelated.inherited VALUES (99)');
	histories = await history();
	otherRedis = new Redis({ ...runtime.config.redis, db: 1, keyPrefix: undefined });
	await otherRedis.set(`${runtime.config.redis.prefix}:reset-unrelated-db`, 'retained');
	pubsubRedis = new Redis({ ...runtime.config.redisForPubsub, keyPrefix: undefined });
	await pubsubRedis.set(`${runtime.config.redis.prefix}:pubsub-retained`, 'retained');
	pubsubRedis.on('message', (_topic, payload) => {
		const event = JSON.parse(payload);
		if (event.channel === 'internal') {
			notifications.push(event.message);
		}
	});
	await pubsubRedis.subscribe(new URL(runtime.config.url).host);
	http = await startTestHttpApp(runtime);
});
beforeEach(async () => {
	await resources.dataSource.query('INSERT INTO public.reset_sentinel VALUES (1)');
	await resources.dataSource.query('INSERT INTO backend_internal.reset_sentinel VALUES (1)');
	await resources.redis.set('reset-sentinel', 'retained');
	notifications.length = 0;
});
afterEach(async () => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	await resources.dataSource.query('DROP TABLE IF EXISTS unrelated.reference');
	await resources.dataSource.query('DELETE FROM ONLY public.reset_sentinel');
	await resources.dataSource.query('DELETE FROM backend_internal.reset_sentinel');
	if (resources.redis.status === 'ready') {
		await resources.redis.del('reset-sentinel');
	}
});
afterAll(async () => {
	try {
		await http?.close();
	} finally {
		otherRedis?.disconnect();
		pubsubRedis?.disconnect();
		try {
			await runtime?.close();
		} finally {
			disposableRedis?.close();
		}
	}
});

test('normal HTTP input validation works and production reset leaves PostgreSQL and Redis untouched', async () => {
	vi.stubEnv('NODE_ENV', 'production');
	bind();
	const valid = await post('test', { required: false });
	expect(valid.status).toBe(200);
	expect(await valid.json()).toEqual({ required: false, default: 'hello', nullableDefault: 'hello' });
	const response = await post('reset-db');
	expect(response.status).toBe(500);
	expect(await response.json()).toHaveProperty('error.code', 'INTERNAL_ERROR');
	expect(await stored()).toEqual([{ id: 1 }]);
	expect(await resources.redis.get('reset-sentinel')).toBe('retained');
});

test('NODE_ENV=test alone and stale target bindings cannot flush the configured storage', async () => {
	vi.stubEnv('NODE_ENV', 'test');
	bind();
	const stalePubsub = JSON.parse(process.env.BACKEND_NEXT_TEST_RESET_TARGET!);
	stalePubsub.pubsub.topic = 'other-environment.test';
	for (const target of ['', JSON.stringify({ database: {}, redis: {} }), JSON.stringify(stalePubsub)]) {
		vi.stubEnv('BACKEND_NEXT_TEST_RESET_TARGET', target);
		expect((await post('reset-db')).status).toBe(500);
		expect(await stored()).toEqual([{ id: 1 }]);
		expect(await resources.redis.get('reset-sentinel')).toBe('retained');
	}
});

test('reset clears both runtime schemas, preserves histories and other storage, refreshes Meta and permits the next operation', async () => {
	vi.stubEnv('NODE_ENV', 'test');
	bind();
	await resources.meta.fetch(true);
	await resources.dataSource.query('UPDATE meta SET name = \'before-reset\'');
	expect((await resources.meta.fetch(true)).name).toBe('before-reset');
	const response = await post('reset-db');
	expect(response.status).toBe(204);
	expect(await response.text()).toBe('');
	expect(await stored()).toEqual([]);
	expect(await resources.dataSource.query('SELECT * FROM backend_internal.reset_sentinel')).toEqual([]);
	expect(await history()).toEqual(histories);
	expect(await resources.dataSource.query('SELECT * FROM unrelated.keep')).toEqual([{ id: 1 }]);
	expect(await resources.dataSource.query('SELECT * FROM unrelated.inherited')).toEqual([{ id: 99 }]);
	expect(await resources.redis.get('reset-sentinel')).toBe(null);
	expect(await otherRedis.get(`${runtime.config.redis.prefix}:reset-unrelated-db`)).toBe('retained');
	const pubsubData = otherRedis.duplicate({ db: 2 });
	try {
		expect(await pubsubData.get(`${runtime.config.redis.prefix}:pubsub-retained`)).toBe('retained');
	} finally {
		pubsubData.disconnect();
	}
	expect((await resources.meta.fetch()).name).toBe(null);
	expect(notifications.some(event => event.type === 'metaUpdated' && event.body.after.name === null)).toBe(true);
	await resources.dataSource.query('INSERT INTO public.reset_sentinel VALUES (2)');
	expect(await stored()).toEqual([{ id: 2 }]);
	expect((await post('test', { required: true, string: 'after reset' })).status).toBe(200);
});

test('cross-schema references fail atomically without CASCADE after the upstream-ordered Redis flush; retry recovers', async () => {
	vi.stubEnv('NODE_ENV', 'test');
	bind();
	await resources.dataSource.query('UPDATE ONLY public.reset_sentinel SET id = 2');
	await resources.dataSource.query('CREATE TABLE unrelated.reference (id integer REFERENCES public.reset_sentinel(id))');
	await resources.dataSource.query('INSERT INTO unrelated.reference VALUES (2)');
	await resources.redis.set('reset-sentinel', 'will be cleared');
	expect((await post('reset-db')).status).toBe(500);
	expect(await stored()).toEqual([{ id: 2 }]);
	expect(await resources.dataSource.query('SELECT * FROM unrelated.reference')).toEqual([{ id: 2 }]);
	expect(await history()).toEqual(histories);
	expect(await resources.redis.get('reset-sentinel')).toBe(null);
	await resources.dataSource.query('DROP TABLE unrelated.reference');
	expect((await post('reset-db')).status).toBe(204);
	expect(await stored()).toEqual([]);
});

test('publication failure leaves reset committed and the HTTP response successful', async () => {
	vi.stubEnv('NODE_ENV', 'test');
	bind();
	vi.spyOn(resources, 'publishInternalEvent').mockRejectedValueOnce(new Error('publication unavailable'));
	expect((await post('reset-db')).status).toBe(204);
	expect(await stored()).toEqual([]);
	expect(await resources.dataSource.query('SELECT * FROM backend_internal.reset_sentinel')).toEqual([]);
	expect(await history()).toEqual(histories);
	expect((await resources.meta.fetch()).name).toBe(null);
});

test('Redis failure stops before database reset', async () => {
	vi.stubEnv('NODE_ENV', 'test');
	bind();
	await resources.dataSource.query('UPDATE ONLY public.reset_sentinel SET id = 3');
	await resources.redis.call('ACL', 'SETUSER', 'default', '-flushdb');
	try {
		expect((await post('reset-db')).status).toBe(500);
		expect(await stored()).toEqual([{ id: 3 }]);
		expect(await history()).toEqual(histories);
	} finally {
		await resources.redis.call('ACL', 'SETUSER', 'default', '+flushdb');
	}
});
