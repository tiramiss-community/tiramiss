/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiAccessToken, MiSwSubscription, MiUser, MiMeta } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { assertSchemaMatches } from '../../src/platform/database/check-schema.js';
import { assertMigrationsApplied } from '../../src/platform/database/check-migrations.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import corpus from '../../../../docs/superpowers/compatibility/push-registration/corpus.json' with { type: 'json' };
import observations from '../../../../docs/superpowers/compatibility/push-registration/observations.json' with { type: 'json' };
import { createPushRegistrationHttp } from '../../src/composition/push-registration-http.js';
import { openPushCacheProcess } from '../helpers/push-cache-process.js';
import type { Server } from 'node:http';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let server: Server;
let app: ReturnType<typeof createBackendHttpApp>;
let url: string;
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('push-test', () => { }));
	await resources.dataSource.getRepository(MiUser).insert([
		{ id: 'alice', username: 'alice', usernameLower: 'alice', token: 'alicetoken123456' },
		{ id: 'bob', username: 'bob', usernameLower: 'bob', token: 'bobtoken12345678' },
	]);
	await resources.dataSource.getRepository(MiAccessToken).insert({ id: 'app', userId: 'alice', token: 'applicationaccesstoken', hash: 'applicationaccesstoken', permission: ['read:account', 'write:account'] });
	await resources.dataSource.getRepository(MiMeta).update((await resources.meta.fetch()).id, { swPublicKey: corpus.publicKey });
	await resources.meta.fetch(true);
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	if (app) {
		await drainHttpAppWork(app);
	}
	await resources?.close();
	await database?.close();
});

async function request(operation: string, input: unknown, token: string | null) {
	return fetch(`${url}/api/sw/${operation}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: token, ...input as object }) });
}

for (const item of corpus.cases) {
	test(`normal HTTP/PG matches fixed endpoint: ${item.id}`, async () => {
		const repository = resources.dataSource.getRepository(MiSwSubscription);
		await repository.clear();
		if (item.rows.length) {
			await repository.insert(item.rows);
		}
		const source = observations.cases.find(row => row.id === item.id)!;
		const response = await request(item.operation, item.input, item.actor === 'alice' ? 'alicetoken123456' : item.actor === 'bob' ? 'bobtoken12345678' : null);
		if (source.error) {
			expect(response.status).toBe(400);
			expect((await response.json()).error).toMatchObject(source.error);
		} else if (source.result === null) {
			expect(response.status).toBe(204);
		} else {
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual(source.result);
		}
		const rows = await resources.dataSource.query('SELECT id, "userId", endpoint, auth, publickey, "sendReadMessage" FROM sw_subscription ORDER BY id');
		for (const row of rows) {
			if (!item.rows.some(initial => initial.id === row.id)) {
				row.id = corpus.newId;
			}
		}
		expect(rows.sort((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id))).toEqual([...source.rows].sort((a, b) => a.id.localeCompare(b.id)));
	});
}
test('secure native-only qualification precedes input and suspension checks', async () => {
	for (const operation of ['register', 'show-registration', 'update-registration']) {
		for (const token of [null, 'applicationaccesstoken']) {
			const response = await request(operation, {}, token);
			expect(response.status).toBe(400);
			expect((await response.json()).error.code).toBe('ACCESS_DENIED');
		}
		const invalid = await request(operation, {}, 'invalid-token');
		expect(invalid.status).toBe(401);
		expect((await invalid.json()).error.code).toBe('AUTHENTICATION_FAILED');
	}
	await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: true });
	try {
		expect((await (await request('register', {}, 'alicetoken123456')).json()).error.code).toBe('YOUR_ACCOUNT_SUSPENDED');
		// Public unregister retains its source credential/suspension rules.
		expect((await request('unregister', { endpoint: 'anything', auth: 'x', publickey: 'y' }, 'applicationaccesstoken')).status).toBe(204);
	} finally {
		await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false });
	}
});
test('registration refresh runs after committed writes and diagnostic failure keeps the successful response', async () => {
	const repository = resources.dataSource.getRepository(MiSwSubscription);
	await repository.clear();
	const refresh = resources.pushSubscriptions.refresh;
	resources.pushSubscriptions.refresh = async () => {
		throw Error('Redis refresh unavailable');
	};
	try {
		const response = await request('register', { endpoint: 'https://push.example/saved', auth: 'x', publickey: 'y' }, 'alicetoken123456');
		expect(response.status).toBe(200);
		expect(await repository.countBy({ userId: 'alice', endpoint: 'https://push.example/saved' })).toBe(1);
	} finally {
		resources.pushSubscriptions.refresh = refresh;
	}
});
test('database failures preserve previous registrations', async () => {
	const repository = resources.dataSource.getRepository(MiSwSubscription);
	await repository.clear();
	await repository.insert({ id: 'bounds', userId: 'alice', endpoint: 'https://push.example/bounds', auth: 'x', publickey: 'y' });
	for (const extra of [{ auth: 'x'.repeat(257) }, { publickey: 'y'.repeat(129) }]) {
		expect((await request('register', { endpoint: 'https://push.example/bounds', auth: 'x', publickey: 'y', ...extra }, 'alicetoken123456')).status).toBe(500);
	}
	expect(await repository.count()).toBe(1);
	await resources.dataSource.query('ALTER TABLE sw_subscription RENAME TO sw_subscription_unavailable');
	try {
		expect((await request('update-registration', { endpoint: 'https://push.example/bounds', sendReadMessage: true }, 'alicetoken123456')).status).toBe(500);
	} finally {
		await resources.dataSource.query('ALTER TABLE sw_subscription_unavailable RENAME TO sw_subscription');
	}
	expect((await repository.findOneByOrFail({ id: 'bounds' })).sendReadMessage).toBe(false);
});
test('production unregister charges user and guest quotas before malformed input, with optional guest bypass', async () => {
	const previous = process.env.NODE_ENV;
	process.env.NODE_ENV = 'production';
	try {
		const rateApp = createBackendHttpApp(resources, { ...database.config, enableIpRateLimit: true });
		const rateServer = await listenHttp(rateApp, { port: 0 });
		const rateUrl = `http://127.0.0.1:${(rateServer.address() as { port: number }).port}`;
		try {
			for (const token of [null, 'alicetoken123456']) {
				for (let i = 0; i < 30; i++) {
					const response = await fetch(`${rateUrl}/api/sw/unregister`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: token }) });
					expect(response.status).toBe(400);
					expect((await response.json()).error.code).toBe('INVALID_PARAM');
				}
				const response = await fetch(`${rateUrl}/api/sw/unregister`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: token }) });
				expect(response.status).toBe(429);
				expect((await response.json()).error.code).toBe('RATE_LIMIT_EXCEEDED');
				expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
			}
		} finally {
			await closeHttp(rateServer); await drainHttpAppWork(rateApp);
		}
		const bypass = createPushRegistrationHttp(resources, { ...database.config, enableIpRateLimit: false });
		expect((await bypass.request('/api/sw/unregister', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
	} finally {
		if (previous === undefined) {
			delete process.env.NODE_ENV;
		} else {
			process.env.NODE_ENV = previous;
		}
	}
});
test('two real processes preserve fixed cache refresh, memory expiry and Redis expiry', async () => {
	const comparisons = [];
	for (const mode of ['source', 'next'] as const) {
		const repository = resources.dataSource.getRepository(MiSwSubscription);
		await repository.clear();
		await resources.redis.del('kvcache:userSwSubscriptions:alice');
		await repository.insert({ id: 'cached', userId: 'alice', endpoint: 'https://push.example/cache', auth: 'x', publickey: 'y', sendReadMessage: false });
		const a = await openPushCacheProcess(mode, database.config);
		let b: Awaited<ReturnType<typeof openPushCacheProcess>> | undefined;
		const observed = [];
		try {
			b = await openPushCacheProcess(mode, database.config);
			observed.push(await a.send('fetch'), await b.send('fetch'));
			await repository.update('cached', { sendReadMessage: true });
			await a.send('refresh');
			observed.push(await a.send('fetch'), await b.send('fetch'));
			const ttl = await resources.redis.ttl('kvcache:userSwSubscriptions:alice');
			expect(ttl).toBeGreaterThan(3590); expect(ttl).toBeLessThanOrEqual(3600);
			await b.send('now', { value: 180001 });
			observed.push(await b.send('fetch'));
			await repository.update('cached', { sendReadMessage: false });
			await b.send('now', { value: 360002 });
			observed.push(await b.send('fetch'));
			await resources.redis.pexpire('kvcache:userSwSubscriptions:alice', 1);
			await new Promise(resolve => setTimeout(resolve, 10));
			await b.send('now', { value: 540003 });
			observed.push(await b.send('fetch'));
			const reads = observed as Array<Array<{ sendReadMessage: boolean }>>;
			expect(reads.map(rows => rows[0].sendReadMessage)).toEqual([false, false, true, false, true, true, false]);
			comparisons.push(observed);
		} finally {
			await Promise.all([a.close(), b?.close()]);
		}
	}
	expect(comparisons[1]).toEqual(comparisons[0]);
});
test('upstream schema, column bounds and user cascade remain intact', async () => {
	await assertMigrationsApplied(database.config.database);
	await assertSchemaMatches(database.config.database);
	const repository = resources.dataSource.getRepository(MiSwSubscription);
	await repository.clear();
	await expect(repository.insert({ id: 'bad', userId: 'alice', endpoint: 'x'.repeat(513), auth: 'x', publickey: 'y' })).rejects.toThrow();
	await expect(repository.insert({ id: 'bad', userId: 'missing', endpoint: 'x', auth: 'x', publickey: 'y' })).rejects.toThrow();
	await repository.insert({ id: 'cascade', userId: 'bob', endpoint: 'x', auth: 'x', publickey: 'y' });
	await resources.dataSource.getRepository(MiUser).delete('bob');
	expect(await repository.count()).toBe(0);
});
