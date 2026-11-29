/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import * as os from 'node:os';
import vm from 'node:vm';
import ts from 'typescript';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { MiAccessToken, MiModerationLog, MiUser } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { listenHttp, closeHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import type { Server } from 'node:http';

vi.mock('node:os', async importOriginal => ({ ...await importOriginal<object>(), hostname: () => 'fixed-machine', platform: () => 'linux', cpus: () => [{ model: 'fixed-cpu' }, { model: 'fixed-cpu' }] }));
vi.mock('systeminformation', () => ({ mem: async () => ({ total: 8589934592 }), fsSize: async () => [{ size: 123456789, used: 654321 }], networkInterfaceDefault: async () => 'eth-fixed' }));
const systemInfo = { mem: async () => ({ total: 8589934592 }), fsSize: async () => [{ size: 123456789, used: 654321 }], networkInterfaceDefault: async () => 'eth-fixed' };
const fixture = JSON.parse(readFileSync(new URL('../../../../docs/superpowers/compatibility/admin-stats/observations.json', import.meta.url), 'utf8'));
const endpoints = ['get-index-stats', 'get-table-stats', 'server-info'] as const;
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let seed: Awaited<ReturnType<typeof seedRoleHttp>>;
let server: Server;
let origin: string;

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('admin-stats-test', () => {}));
	seed = await seedRoleHttp(resources.dataSource);
	for (const endpoint of endpoints) {
		const kind = endpoint === 'server-info' ? 'server-info' : endpoint === 'get-index-stats' ? 'index-stats' : 'table-stats';
		await resources.dataSource.getRepository(MiAccessToken).insert({ id: seed.codec.newId(Date.now()), userId: seed.actors.root.id, token: `scope-${endpoint}`, hash: `hash-${endpoint}`, permission: [`read:admin:${kind}`] });
	}
	server = await listenHttp(createBackendHttpApp(resources, database.config), { port: 0 });
	origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
	try {
		if (server) {
			await closeHttp(server);
		}
	} finally {
		try {
			await resources?.close();
		} finally {
			await database?.close();
		}
	}
});

function post(endpoint: string, token: string | null = seed.actors.root.token, body: unknown = {}, bearer?: string) {
	return fetch(`${origin}/api/admin/${endpoint}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify({ ...(token === null ? {} : { i: token }), ...(body as object) }) });
}

function sourceCallback(endpoint: string, query = (sql: string) => resources.dataSource.query(sql), redis = resources.redis) {
	const source = fixture.sources.find((entry: { path: string }) => entry.path.endsWith(`/${endpoint}.ts`));
	return vm.runInNewContext(ts.transpile(`(function () { return ${source.callback}; }).call(deps)`, { target: ts.ScriptTarget.ES2022 }), { os, process, systemInfo, deps: { db: { query }, redisClient: redis } }) as () => Promise<unknown>;
}

function json(value: unknown) {
	return JSON.parse(JSON.stringify(value));
}

for (const endpoint of endpoints) {
	test(`${endpoint}: real HTTP/PG/Redis equals pinned callback and does not change business data`, async () => {
		const usersBefore = await resources.dataSource.getRepository(MiUser).find({ order: { id: 'ASC' } });
		const expected = json(await sourceCallback(endpoint)());
		const response = await post(endpoint);
		expect(response.status, await response.clone().text()).toBe(200);
		expect(await response.json()).toEqual(expected);
		expect(await resources.dataSource.getRepository(MiUser).find({ order: { id: 'ASC' } })).toEqual(usersBefore);
		expect(await resources.dataSource.getRepository(MiModerationLog).count()).toBe(0);
	});
	for (const [actor, status, code] of [
		['guest', 401, 'CREDENTIAL_REQUIRED'], ['invalid', 401, 'AUTHENTICATION_FAILED'], ['ordinary', 403, 'ROLE_PERMISSION_DENIED'],
		['suspended', 403, 'YOUR_ACCOUNT_SUSPENDED'], ['expired', 403, 'ROLE_PERMISSION_DENIED'], ['readScope', 403, 'PERMISSION_DENIED'],
	] as const) {
		test(`${endpoint}: ${actor} rejected before statistics acquisition`, async () => {
			const query = vi.spyOn(resources.dataSource, 'query');
			const response = await post(endpoint, actor === 'guest' ? null : seed.actors[actor].token);
			expect(response.status).toBe(status);
			expect(await response.json()).toHaveProperty('error.code', code);
			expect(query.mock.calls.filter(([sql]) => /pg_indexes|pg_total_relation_size|SHOW server_version/.test(sql))).toEqual([]);
		});
	}
	test(`${endpoint}: admin role and matching scoped token succeed; bearer wins`, async () => {
		expect((await post(endpoint, seed.actors.administrator.token)).status).toBe(200);
		expect((await post(endpoint, `scope-${endpoint}`)).status).toBe(200);
		expect((await post(endpoint, seed.actors.root.token, {}, seed.actors.invalid.token)).status).toBe(401);
		expect((await post(endpoint, seed.actors.invalid.token, {}, `scope-${endpoint}`)).status).toBe(200);
	});
	test(`${endpoint}: preserves moderator distinction`, async () => {
		const response = await post(endpoint, seed.actors.moderator.token);
		expect(response.status).toBe(endpoint === 'server-info' ? 200 : 403);
	});
	test(`${endpoint}: database failures become HTTP internal errors`, async () => {
		vi.spyOn(resources.dataSource, 'query').mockRejectedValue(new Error('permission denied'));
		await expect(sourceCallback(endpoint)()).rejects.toThrow('permission denied');
		const response = await post(endpoint);
		expect(response.status).toBe(500);
		expect(await response.json()).toHaveProperty('error.info.e.message', 'permission denied');
	});
}

test('catalogue empty results preserve HTTP shapes', async () => {
	vi.spyOn(resources.dataSource, 'query').mockResolvedValue([]);
	for (const [endpoint, expected] of [['get-index-stats', []], ['get-table-stats', {}]] as const) {
		expect(json(await sourceCallback(endpoint)())).toEqual(expected);
		const response = await post(endpoint);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual(expected);
	}
});

test('real PostgreSQL permission denial agrees with pinned table callback', async () => {
	const role = `stats_${randomUUID().replaceAll('-', '')}`;
	await resources.dataSource.query(`CREATE ROLE "${role}"`);
	const runner = resources.dataSource.createQueryRunner();
	try {
		await runner.connect();
		await runner.startTransaction();
		await runner.query('REVOKE EXECUTE ON FUNCTION pg_total_relation_size(regclass) FROM PUBLIC');
		await runner.query(`SET LOCAL ROLE "${role}"`);
		await expect(sourceCallback('get-table-stats', sql => runner.query(sql))()).rejects.toThrow('permission denied');
		await runner.rollbackTransaction();
		await runner.startTransaction();
		await runner.query('REVOKE EXECUTE ON FUNCTION pg_total_relation_size(regclass) FROM PUBLIC');
		await runner.query(`SET LOCAL ROLE "${role}"`);
		vi.spyOn(resources.dataSource, 'query').mockImplementation(sql => runner.query(sql));
		const response = await post('get-table-stats');
		expect(response.status).toBe(500);
		expect(await response.json()).toHaveProperty('error.info.e.message', 'permission denied for function pg_total_relation_size');
	} finally {
		vi.restoreAllMocks();
		if (runner.isTransactionActive) {
			await runner.rollbackTransaction();
		}
		try {
			await runner.release();
		} finally {
			await resources.dataSource.query(`DROP ROLE "${role}"`);
		}
	}
});

test('Redis acquisition failure agrees with source and returns no partial system information', async () => {
	vi.spyOn(resources.redis, 'info').mockRejectedValue(new Error('redis unavailable'));
	await expect(sourceCallback('server-info')()).rejects.toThrow('redis unavailable');
	const response = await post('server-info');
	expect(response.status).toBe(500);
	expect(await response.json()).toHaveProperty('error.info.e.message', 'redis unavailable');
});
