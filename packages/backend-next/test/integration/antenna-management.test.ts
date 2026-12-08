/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiAccessToken, MiAntenna, MiMeta, MiUser, MiUserList, MiUserProfile } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { configuration, freePort, launch } from '../helpers/process.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import corpus from '../../../../docs/superpowers/compatibility/antenna-management/corpus.json' with { type: 'json' };
import observations from '../../../../docs/superpowers/compatibility/antenna-management/observations.json' with { type: 'json' };
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let url: string;
const input = { name: 'news', src: 'all', keywords: [['hello']], excludeKeywords: [], users: [], caseSensitive: false, withReplies: false, withFile: false };
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('antenna-management-test', () => {}));
	await resources.dataSource.getRepository(MiUser).insert([
		{ id: 'alice', username: 'alice', usernameLower: 'alice', token: 'alicetoken123456' },
		{ id: 'bob', username: 'bob', usernameLower: 'bob', token: 'bobtoken12345678' },
	]);
	await resources.dataSource.getRepository(MiMeta).insert({ id: 'singleton', rootUserId: 'alice' });
	await resources.dataSource.getRepository(MiUserProfile).insert({ userId: 'alice' });
	await resources.dataSource.getRepository(MiUserList).insert(corpus.lists.map(row => ({ ...row, name: row.id })));
	await resources.dataSource.getRepository(MiAccessToken).insert([
		{ id: 'read', userId: 'alice', token: 'readtoken123456789', hash: 'readtoken123456789', permission: ['read:account'] },
		{ id: 'write', userId: 'alice', token: 'writetoken12345678', hash: 'writetoken12345678', permission: ['write:account'] },
	]);
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
	if (server) {
		await closeHttp(server);
		await drainHttpAppWork(app);
	}
	await resources?.close();
	await database?.close();
});

function request(operation: string, body: object = {}, token: string | null = 'alicetoken123456', host = url) {
	return fetch(`${host}/api/antennas/${operation}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: token, ...body }) });
}

for (const expected of observations.cases) {
	const item = corpus.cases.find(row => row.id === expected.id)!;
	if ('fail' in item) {
		continue;
	}
	test(`normal HTTP and PostgreSQL match fixed source: ${item.id}`, async () => {
		const antennas = resources.dataSource.getRepository(MiAntenna);
		await antennas.createQueryBuilder().delete().execute();
		await antennas.insert(corpus.rows.map(row => ({ ...row, src: row.src as MiAntenna['src'], lastUsedAt: new Date(row.lastUsedAt) })));
		await resources.dataSource.getRepository(MiMeta).update('singleton', { policies: { antennaLimit: 'limit' in item ? item.limit : 5 } as never });
		const before = Date.now();
		const response = await request(item.operation, item.input);
		const body = response.status === 204 ? undefined : await response.json();
		const actualRows = await antennas.find({ order: { id: 'ASC' } });
		const createdId = actualRows.find(row => !corpus.rows.some(initial => initial.id === row.id))?.id;
		const normalize = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (key, val) => {
			if (val === createdId && createdId) {
				return corpus.newId;
			}
			if (key === 'createdAt') {
				return new Date(corpus.now).toISOString();
			}
			if (key === 'lastUsedAt' && new Date(val).getTime() >= before) {
				return new Date(corpus.now).toISOString();
			}
			return val;
		}));
		if (expected.error) {
			expect(response.status).toBe(400);
			expect(body.error).toMatchObject(expected.error);
		} else {
			expect(response.status, JSON.stringify(body)).toBe(item.operation === 'delete' ? 204 : 200);
			if ('result' in expected) {
				expect(normalize(body)).toEqual(expected.result);
			}
		}
		if (createdId) {
			expect(createIdCodec(database.config.id).createdAtFromId(createdId)).toBeGreaterThanOrEqual(before);
		}
		const fields = Object.keys(corpus.rows[0]);
		const actual = actualRows.map(row => Object.fromEntries(fields.map(key => [key, row[key as keyof MiAntenna]])));
		const sort = (rows: unknown) => (rows as Array<{ id: string }>).sort((a, b) => a.id.localeCompare(b.id));
		expect(sort(normalize(actual))).toEqual(sort(structuredClone(expected.rows)));
	});
}

test('scope, guest, suspension, moved accounts and invalid input preserve ownership', async () => {
	for (const operation of ['create', 'update', 'delete', 'show', 'list']) {
		const guest = await request(operation, {}, null);
		expect((await guest.json()).error.code).toBe('CREDENTIAL_REQUIRED');
		const token = operation === 'show' || operation === 'list' ? 'writetoken12345678' : 'readtoken123456789';
		expect((await (await request(operation, {}, token)).json()).error.code).toBe('PERMISSION_DENIED');
	}
	await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: true });
	try {
		expect((await (await request('create', {}, 'readtoken123456789')).json()).error.code).toBe('YOUR_ACCOUNT_SUSPENDED');
	} finally {
		await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false, movedToUri: 'https://elsewhere.test/user' });
	}
	try {
		for (const operation of ['create', 'update']) {
			expect((await (await request(operation)).json()).error.code).toBe('YOUR_ACCOUNT_MOVED');
		}
		expect((await request('list')).status).toBe(200);
	} finally {
		await resources.dataSource.getRepository(MiUser).update('alice', { movedToUri: null });
	}
});

test('unavailable table returns ordinary HTTP failures without changing saved rows', async () => {
	const repo = resources.dataSource.getRepository(MiAntenna);
	const before = await repo.find();
	await resources.dataSource.query('ALTER TABLE antenna RENAME TO antenna_unavailable');
	try {
		for (const operation of ['create', 'update', 'delete', 'show', 'list']) {
			const response = await request(operation, operation === 'create' ? input : { antennaId: 'antenna' });
			expect(response.status).toBe(500);
			expect((await response.json()).error.code).toBe('INTERNAL_ERROR');
		}
	} finally {
		await resources.dataSource.query('ALTER TABLE antenna_unavailable RENAME TO antenna');
	}
	expect(await repo.find()).toEqual(before);
});

test('publication failure keeps committed creation/update/delete successful and drains diagnostics', async () => {
	const failedApp = createBackendHttpApp({ ...resources, publishInternalEvent: async () => {
 throw Error('publisher unavailable'); 
} }, database.config);
	await resources.dataSource.getRepository(MiAntenna).createQueryBuilder().delete().execute();
	const call = (operation: string, body: object) => failedApp.request(`/api/antennas/${operation}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: 'alicetoken123456', ...body }) });
	const created = await call('create', input);
	expect(created.status).toBe(200);
	const { id } = await created.json();
	expect((await call('update', { antennaId: id, name: 'saved' })).status).toBe(200);
	expect((await resources.dataSource.getRepository(MiAntenna).findOneByOrFail({ id })).name).toBe('saved');
	expect((await call('delete', { antennaId: id })).status).toBe(204);
	await drainHttpAppWork(failedApp);
	expect(await resources.dataSource.getRepository(MiAntenna).count()).toBe(0);
});

test('two normal HTTP child processes apply create/update/delete before matching subsequent posts', async () => {
	await resources.dataSource.getRepository(MiAntenna).createQueryBuilder().delete().execute();
	const portA = await freePort();
	const portB = await freePort();
	const configA = await configuration({ ...database.config, http: { port: portA } });
	const configB = await configuration({ ...database.config, http: { port: portB } });
	const childA = launch('built/entrypoints/http.js', configA.path);
	const childB = launch('built/entrypoints/http.js', configB.path);
	const hostA = `http://127.0.0.1:${portA}`;
	const hostB = `http://127.0.0.1:${portB}`;
	const post = async (host: string, text: string) => {
		const response = await fetch(`${host}/api/notes/create`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: 'alicetoken123456', text, localOnly: true }) });
		expect(response.status, await response.clone().text()).toBe(200);
		return (await response.json()).createdNote.id as string;
	};
	try {
		await Promise.all([childA.ready, childB.ready]);
		await post(hostA, 'warm A');
		await post(hostB, 'warm B');
		const response = await request('create', input, 'alicetoken123456', hostA);
		expect(response.status, await response.clone().text()).toBe(200);
		const { id } = await response.json();
		const timeline = `list:antennaTimeline:${id}`;
		// Pub/sub has no delivery acknowledgement; observe a matching subsequent post.
		let first = '';
		await expect.poll(async () => {
			first = await post(hostB, 'hello initial');
			return (await resources.redis.lrange(timeline, 0, -1)).includes(first);
		}, { timeout: 10000 }).toBe(true);
		const changed = await request('update', { antennaId: id, keywords: [['changed']] }, 'alicetoken123456', hostA);
		expect(changed.status).toBe(200);
		let second = '';
		await expect.poll(async () => {
			second = await post(hostB, 'changed matching');
			return (await resources.redis.lrange(timeline, 0, -1)).includes(second);
		}, { timeout: 10000 }).toBe(true);
		const rejected = await post(hostB, 'hello no longer matches');
		await drainHttpAppWork(app);
		expect(await resources.redis.lrange(timeline, 0, -1)).not.toContain(rejected);
		const sentinelResponse = await request('create', { ...input, name: 'sentinel', keywords: [['changed']] }, 'alicetoken123456', hostA);
		const sentinel = await sentinelResponse.json();
		expect(sentinelResponse.status).toBe(200);
		await expect.poll(async () => {
			const probe = await post(hostB, 'changed sentinel');
			return (await resources.redis.lrange(`list:antennaTimeline:${sentinel.id}`, 0, -1)).includes(probe);
		}, { timeout: 10000 }).toBe(true);
		expect((await request('delete', { antennaId: id }, 'alicetoken123456', hostA)).status).toBe(204);
		const afterDelete = await post(hostB, 'changed after deletion');
		await expect.poll(() => resources.redis.lrange(`list:antennaTimeline:${sentinel.id}`, 0, -1)).toContain(afterDelete);
		expect(await resources.redis.lrange(timeline, 0, -1)).not.toContain(afterDelete);
	} finally {
		childA.child.kill('SIGTERM'); childB.child.kill('SIGTERM');
		expect((await childA.exit).code, childA.output()).toBe(0);
		expect((await childB.exit).code, childB.output()).toBe(0);
		await configA.close(); await configB.close();
	}
}, 60000);
