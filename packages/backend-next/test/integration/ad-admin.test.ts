/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { MiAccessToken, MiAd, MiModerationLog } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { createAdAdminStore } from '../../src/platform/database/ad-admin.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import { adSourceAccess, AdSourceError, createAdSource } from '../helpers/ad-source.js';
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let url: string;
let seed: Awaited<ReturnType<typeof seedRoleHttp>>;
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
const attributes = { url: 'arbitrary URL', imageUrl: 'image', memo: '広告 🌟', place: 'arbitrary', priority: 'high', ratio: -2, expiresAt: 2000000000000, startsAt: 0, dayOfWeek: 999 };
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('ad-admin-test', () => {}));
	seed = await seedRoleHttp(resources.dataSource);
	for (const scope of ['read', 'write']) {
		await resources.dataSource.getRepository(MiAccessToken).insert({ id: seed.codec.newId(), userId: seed.actors.moderator.id, token: `ad-${scope}-token`, hash: `ad-${scope}-token`, permission: [`${scope}:admin:ad`] });
	}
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
beforeEach(async () => {
	await drainHttpAppWork(app);
	await resources.dataSource.getRepository(MiAd).clear();
	await resources.dataSource.getRepository(MiModerationLog).clear();
});

async function call(operation: string, params: object = {}, token: string | null = seed.actors.moderator.token) {
	return fetch(`${url}/api/admin/ad/${operation}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...params, i: token }) });
}

async function logs() {
	await drainHttpAppWork(app);
	return json((await resources.dataSource.getRepository(MiModerationLog).find({ order: { id: 'ASC' } })).map(row => ({ actorId: row.userId, type: row.type, info: row.info })));
}

test('normal listening HTTP CRUD compares saved attributes, list rendering and all three real audit payloads with pinned callbacks', async () => {
	const response = await call('create', attributes);
	expect(response.status).toBe(200);
	const created = await response.json();
	expect(created).toMatchObject({ ...attributes, startsAt: new Date(0).toISOString(), expiresAt: new Date(attributes.expiresAt).toISOString(), isSensitive: false });
	const patch = { id: created.id, memo: 'updated', ratio: 0, dayOfWeek: 0, isSensitive: true, startsAt: -1, expiresAt: 0 };
	expect((await call('update', patch)).status).toBe(204);
	const listed = await (await call('list', { publishing: null })).json();
	expect(listed).toEqual([{ ...created, memo: 'updated', ratio: 0, dayOfWeek: 0, isSensitive: true, startsAt: new Date(-1).toISOString() }]);
	expect((await call('delete', { id: created.id })).status).toBe(204);
	const actualLogs = await logs();
	const source = createAdSource(resources.dataSource.manager, created.id, Date.now(), seed.codec.newId);
	expect(json(await source.call('create', attributes, seed.actors.moderator.id))).toEqual(created);
	await source.call('update', patch, seed.actors.moderator.id);
	expect(json(await source.call('list', { publishing: null }, seed.actors.moderator.id))).toEqual(listed);
	await source.call('delete', { id: created.id }, seed.actors.moderator.id);
	expect(json(source.logs)).toEqual(actualLogs);
	expect(await resources.dataSource.getRepository(MiAd).count()).toBe(0);
});

test('create ignores untrusted extra fields and preserves database false default', async () => {
	const response = await call('create', { ...attributes, id: 'injected', unknown: true });
	expect(response.status).toBe(200);
	const created = await response.json();
	expect(created.id).not.toBe('injected');
	expect(created.isSensitive).toBe(false);
	expect(created).not.toHaveProperty('unknown');
	expect((await logs())[0].info.ad).toEqual(created);
});

for (const [actor, expected] of [['root', 200], ['administrator', 200], ['moderator', 200], ['ordinary', 403], ['expired', 403], ['suspended', 403], ['invalid', 401]] as const) {
	test(`real token and persisted role gate: ${actor}`, async () => {
		const response = await call('list', {}, seed.actors[actor].token);
		expect(response.status).toBe(expected);
		if (actor !== 'invalid') {
			const sourceError = await adSourceAccess({ root: actor === 'root', moderator: actor === 'moderator', administrator: actor === 'administrator' || actor === 'suspended', suspended: actor === 'suspended', permissions: null }, 'list');
			if (sourceError) {
				expect((await response.json()).error).toMatchObject(sourceError);
			}
		}
		expect(await logs()).toEqual([]);
	});
}

test('read/write delegated scopes match pinned gate, guest and invalid input leave no stored effects', async () => {
	for (const operation of ['list', 'create']) {
		for (const scope of ['read', 'write']) {
			const expectedError = await adSourceAccess({ root: false, moderator: true, administrator: false, suspended: false, permissions: [`${scope}:admin:ad`] }, operation);
			const response = await call(operation, operation === 'create' ? attributes : {}, `ad-${scope}-token`);
			if (expectedError) {
				expect((await response.json()).error).toMatchObject(expectedError);
			} else {
				expect(response.status).toBe(200);
			}
		}
	}
	expect((await call('list', {}, null)).status).toBe(401);
	expect((await fetch(`${url}/api/admin/ad/list`)).status).toBe(405);
});

for (const [operation, input] of [
	['create', {}], ['create', { ...attributes, url: '' }], ['create', { ...attributes, ratio: 0.5 }], ['create', { ...attributes, isSensitive: null }],
	['update', { id: 'bad-id' }], ['delete', {}], ['list', { limit: 101 }], ['list', { publishing: 'false' }],
] as const) {
	test(`invalid ${operation} input ${JSON.stringify(input)}`, async () => {
		const response = await call(operation, input);
		expect(response.status).toBe(400);
		expect((await response.json()).error.code).toBe('INVALID_PARAM');
		const source = createAdSource(resources.dataSource.manager, 'unused', Date.now(), seed.codec.newId);
		await expect(source.call(operation, input, seed.actors.moderator.id)).rejects.toThrow('Invalid param.');
		expect(await logs()).toEqual([]);
		expect(await resources.dataSource.getRepository(MiAd).count()).toBe(0);
	});
}

for (const operation of ['update', 'delete']) {
	test(`nonexistent ${operation} retains exact pinned API error and no audit`, async () => {
		const response = await call(operation, { id: 'absent' });
		expect(response.status).toBe(400);
		const source = createAdSource(resources.dataSource.manager, 'unused', Date.now(), seed.codec.newId);
		try {
			await source.call(operation, { id: 'absent' }, seed.actors.moderator.id);
			throw new Error('source unexpectedly succeeded');
		} catch (error) {
			expect(error).toBeInstanceOf(AdSourceError);
			expect((await response.json()).error).toMatchObject((error as AdSourceError).body);
		}
		expect(await logs()).toEqual([]);
	});
}

test('ID-only and epoch-zero-only updates retain pinned TypeORM empty-SET failure', async () => {
	const created = await (await call('create', attributes)).json();
	const initialLogs = await logs();
	const source = createAdSource(resources.dataSource.manager, created.id, Date.now(), seed.codec.newId);
	for (const patch of [{ id: created.id }, { id: created.id, startsAt: 0, expiresAt: 0 }]) {
		expect((await call('update', patch)).status).toBe(500);
		await expect(source.call('update', patch, seed.actors.moderator.id)).rejects.toThrow();
	}
	expect(await logs()).toEqual(initialLogs);
});

test('actual PostgreSQL pagination and publishing boundaries match literal QueryService, including source OR precedence', async () => {
	const atMs = Date.now() - 10000;
	const ids = Array.from({ length: 5 }, (_, i) => seed.codec.newId(atMs - 1000 + i * 100));
	const repository = resources.dataSource.getRepository(MiAd);
	await repository.insert(ids.map((id, i) => ({ ...attributes, id, expiresAt: new Date(i === 0 || i === 3 ? atMs : atMs + 100000), startsAt: new Date(i === 4 ? atMs + 1 : atMs), isSensitive: false })));
	const source = createAdSource(resources.dataSource.manager, 'unused', atMs, () => ids[2]);
	const store = createAdAdminStore(resources.dataSource.manager, () => ids[2]);
	for (const input of [
		{}, { limit: 2 }, { sinceId: ids[1] }, { untilId: ids[3] }, { sinceId: ids[0], untilId: ids[4] },
		{ sinceDate: atMs }, { untilDate: atMs }, { sinceDate: atMs, untilDate: atMs }, { sinceDate: 0 },
		{ sinceId: ids[1], untilDate: 1 }, { publishing: true }, { publishing: false },
		{ publishing: false, untilId: ids[1] }, { publishing: true, untilId: ids[4] },
	]) {
		const actual = await store.list({ limit: 10, publishing: null, ...input }, atMs);
		expect(json(actual)).toEqual(json(await source.call('list', input, seed.actors.moderator.id)));
	}
	expect((await store.list({ limit: 10, publishing: false, untilId: ids[1] }, atMs)).map(row => row.id)).toEqual([ids[4], ids[0]]);
	const httpRows = await (await call('list', { limit: 2, sinceId: ids[0] })).json();
	expect(httpRows.map((row: { id: string }) => row.id)).toEqual([ids[1], ids[2]]);
});

for (const operation of ['create', 'update'] as const) {
	test(`database ${operation} failure preserves rows and emits no successful audit`, async () => {
		const created = operation === 'update' ? await (await call('create', attributes)).json() : null;
		const before = json(await resources.dataSource.getRepository(MiAd).find());
		const initialLogs = await logs();
		await resources.dataSource.query('ALTER TABLE ad ADD CONSTRAINT ad_write_fault CHECK (false) NOT VALID');
		try {
			const params = created ? { id: created.id, memo: 'rejected' } : attributes;
			expect((await call(operation, params)).status).toBe(500);
			const source = createAdSource(resources.dataSource.manager, seed.codec.newId(), Date.now(), seed.codec.newId);
			await expect(source.call(operation, params, seed.actors.moderator.id)).rejects.toThrow();
			expect(source.logs).toEqual([]);
			expect(json(await resources.dataSource.getRepository(MiAd).find())).toEqual(before);
			expect(await logs()).toEqual(initialLogs);
		} finally {
			await resources.dataSource.query('ALTER TABLE ad DROP CONSTRAINT ad_write_fault');
		}
	});
}

test('database delete failure has no successful audit; list failure is surfaced and recovers', async () => {
	const created = await (await call('create', attributes)).json();
	const initialLogs = await logs();
	await resources.dataSource.query("CREATE FUNCTION reject_ad_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'delete rejected'; END $$");
	await resources.dataSource.query('CREATE TRIGGER reject_ad_delete BEFORE DELETE ON ad FOR EACH ROW EXECUTE FUNCTION reject_ad_delete()');
	try {
		expect((await call('delete', { id: created.id })).status).toBe(500);
		const source = createAdSource(resources.dataSource.manager, created.id, Date.now(), seed.codec.newId);
		await expect(source.call('delete', { id: created.id }, seed.actors.moderator.id)).rejects.toThrow('delete rejected');
		expect(source.logs).toEqual([]);
		expect(await resources.dataSource.getRepository(MiAd).count()).toBe(1);
		expect(await logs()).toEqual(initialLogs);
	} finally {
		await resources.dataSource.query('DROP TRIGGER reject_ad_delete ON ad');
		await resources.dataSource.query('DROP FUNCTION reject_ad_delete()');
	}
	await resources.dataSource.query('ALTER TABLE ad RENAME TO ad_unavailable');
	try {
		expect((await call('list')).status).toBe(500);
		const source = createAdSource(resources.dataSource.manager, created.id, Date.now(), seed.codec.newId);
		await expect(source.call('list', {}, seed.actors.moderator.id)).rejects.toThrow();
	} finally {
		await resources.dataSource.query('ALTER TABLE ad_unavailable RENAME TO ad');
	}
	expect((await call('list')).status).toBe(200);
});

test('audit DB and diagnostic failure retain saved HTTP success and drain accepted work', async () => {
	await resources.dataSource.query('ALTER TABLE moderation_log ADD CONSTRAINT ad_audit_fault CHECK (false)');
	const diagnostic = vi.spyOn(resources.logger, 'error').mockImplementation(() => {
		throw new Error('diagnostic fault');
	});
	try {
		expect((await call('create', attributes)).status).toBe(200);
		await expect(drainHttpAppWork(app)).resolves.toBeUndefined();
		expect(await resources.dataSource.getRepository(MiAd).count()).toBe(1);
		expect(await logs()).toEqual([]);
		expect(diagnostic).toHaveBeenCalled();
	} finally {
		diagnostic.mockRestore();
		await resources.dataSource.query('ALTER TABLE moderation_log DROP CONSTRAINT ad_audit_fault');
	}
});
