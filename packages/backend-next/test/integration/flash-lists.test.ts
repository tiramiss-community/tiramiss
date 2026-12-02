/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiFlash, MiFlashLike, MiUser, MiAccessToken } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { createFlashListStore } from '../../src/platform/database/flash-lists.js';
import { loadPinnedFlash } from '../helpers/pinned-flash.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import type { Server } from 'node:http';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let url: string;
const tokens = { alice: 'alicetoken123456', bob: 'bobtoken12345678' };
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('flash-lists-test', () => { }));
	await resources.dataSource.getRepository(MiUser).insert(Object.entries(tokens).map(([id, token]) => ({ id, username: id, usernameLower: id, token })));
	await resources.dataSource.getRepository(MiAccessToken).insert({ id: 'scope', token: 'readonlytoken', hash: 'readonlytoken', userId: 'bob', permission: ['read:flash'] });
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}, 120000);
afterAll(async () => {
	if (server) {
		await closeHttp(server);
	} if (resources) {
		await resources.close();
	} if (database) {
		await database.close();
	}
});

async function request(path: string, input: object = {}, token: string | null = tokens.bob) {
	return fetch(`${url}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, ...(token ? { i: token } : {}) }) });
}

async function reset() {
	await drainHttpAppWork(app);
	await resources.dataSource.getRepository(MiFlash).deleteAll();
	const fixtures = [
		{ id: '00000001aa', title: 'Alpha Beta', summary: 'first', visibility: 'public' as const, likedCount: 3, updatedAt: new Date(1000) },
		{ id: '00000002aa', title: 'alpha', summary: 'BETA', visibility: 'public' as const, likedCount: 3, updatedAt: new Date(2000) },
		{ id: '00000003aa', title: '100%_\\', summary: 'literal', visibility: 'public' as const, likedCount: 1, updatedAt: new Date(3000) },
		{ id: '00000004aa', title: 'Alpha Beta', summary: 'private', visibility: 'private' as const, likedCount: 9, updatedAt: new Date(4000) },
		{ id: '00000005aa', title: 'Zero', summary: '', visibility: 'public' as const, likedCount: 0, updatedAt: new Date(5000) },
		{ id: '00000006aa', title: 'Alpha Beta', summary: 'tie', visibility: 'public' as const, likedCount: 3, updatedAt: new Date(2000) },
	];
	await resources.dataSource.getRepository(MiFlash).insert(fixtures.map(row => ({ ...row, userId: 'alice', script: '', permissions: [] })));
}

async function ids(path: string, input: object = {}, token: string | null = tokens.bob) {
	const response = await request(path, input, token); expect(response.status).toBe(200);
	return (await response.json()).map((row: { id: string }) => row.id);
}

test('featured ranks public positive counts by count, updatedAt, ID with offset', async () => {
	await reset();
	expect(await ids('flash/featured')).toEqual(['00000006aa', '00000002aa', '00000001aa', '00000003aa']);
	expect(await ids('flash/featured', { offset: 1, limit: 2 }, null)).toEqual(['00000002aa', '00000001aa']);
});
const pinned = loadPinnedFlash();

async function source(operation: string, input: object, actorId: string | null) {
	const counts: Promise<unknown>[] = [];
	const repository = resources.dataSource.getRepository(MiFlash);
	const flashsRepository = new Proxy(repository, {
		get(target, name) {
			if (name === 'increment' || name === 'decrement') {
				return (...args: Parameters<typeof repository.increment>) => {
					const task = target[name](...args); counts.push(task); return task;
				};
			}
			const value = Reflect.get(target, name); return typeof value === 'function' ? value.bind(target) : value;
		}
	});
	const flashLikesRepository = resources.dataSource.getRepository(MiFlashLike);
	const codec = createIdCodec('aidx');
	const idService = { gen: (at?: number) => at === undefined ? 'newlike' : (at - 946684800000).toString(36).padStart(8, '0') + '00000000', parse: (id: string) => ({ date: new Date(codec.createdAtFromId(id)) }) };
	const queryService = { idService, makePaginationQuery: pinned.makePaginationQuery };
	const flashService = { flashRepository: flashsRepository, flashLikesRepository, queryService, ...pinned.methods };
	const flashEntityService: any = { flashsRepository, flashLikesRepository, idService, userEntityService: { pack: async (id: string) => ({ id }), packMany: async (ids: string[]) => ids.map(id => ({ id })) }, pack: pinned.pack, packMany: pinned.packMany };
	const flashLikeEntityService: any = { flashEntityService, flashLikesRepository, pack: pinned.packLike, packMany: pinned.packLikes };
	const endpoint = pinned.endpoints[operation];
	const ps = structuredClone(input);
	if (!endpoint.validate(ps)) {
		return { error: { code: 'INVALID_PARAM' } };
	}
	try {
		const result = await endpoint.run.call({ flashsRepository, flashLikesRepository, idService, queryService, flashService, flashEntityService, flashLikeEntityService }, ps, actorId ? { id: actorId } : null);
		await Promise.all(counts);
		return { result: JSON.parse(JSON.stringify(result ?? null)) };
	} catch (error) {
		if (!(error instanceof Object) || !('code' in error) || !('id' in error)) {
			throw error;
		}
		return { error: { code: error.code, id: error.id } };
	}
}

function withoutUser(value: any): any {
	if (Array.isArray(value)) {
		return value.map(withoutUser);
	}
	if (value && typeof value === 'object') {
		return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'user').map(([key, item]) => [key, withoutUser(item)]));
	}
	return value;
}

const listCases: { operation: string; input: object; actor?: string | null }[] = [
	{ operation: 'featured', input: {} }, { operation: 'featured', input: { offset: 1, limit: 2 }, actor: null },
	{ operation: 'my', input: {}, actor: 'alice' },
	...[{ sinceDate: 946684800100 }, { untilDate: 946684800100 }, { sinceDate: 0, untilDate: 0 }, { sinceId: '00000001aa', untilDate: 946684800100 }].map(input => ({ operation: 'my', input, actor: 'alice' })), { operation: 'my', input: { sinceId: '00000002aa', untilId: '00000005aa' }, actor: 'alice' },
	{ operation: 'my', input: { sinceId: '00000002aa', limit: 2 }, actor: 'alice' }, { operation: 'my', input: { untilId: '00000003aa', limit: 1 }, actor: 'alice' },
	{ operation: 'users', input: { userId: 'alice' }, actor: 'alice' }, { operation: 'users', input: { userId: 'unknown' }, actor: null },
	...['Alpha Beta', 'absent Beta', 'Alpha absent', '  ', '%', '_', String.fromCharCode(92), 'ALPHA', 'Alpha  Beta', 'Alpha\tBeta'].map(query => ({ operation: 'search', input: { query }, actor: null })),
	...[null, '  ', '%', '_', 'absent Beta', 'Alpha absent', 'Alpha Beta'].map(search => ({ operation: 'my-likes', input: { search } })),
	{ operation: 'my-likes', input: { sinceId: '00000002ll', limit: 1 } }, { operation: 'my-likes', input: { untilId: '00000003ll' } },
	{ operation: 'featured', input: { limit: 0 } }, { operation: 'featured', input: { offset: -1 } },
	{ operation: 'search', input: { query: '' } }, { operation: 'search', input: { query: 'x'.repeat(101) } },
	{ operation: 'my-likes', input: { search: '' } }, { operation: 'my', input: { limit: 101 } },
];
for (const [index, sample] of listCases.entries()) {
	test(`real PostgreSQL/listening HTTP matches literal pinned list/packer ${index} ${sample.operation} ${JSON.stringify(sample.input)}`, async () => {
		await reset();
		await resources.dataSource.getRepository(MiFlashLike).insert([
			{ id: '00000001ll', userId: 'bob', flashId: '00000003aa' },
			{ id: '00000002ll', userId: 'bob', flashId: '00000001aa' },
			{ id: '00000003ll', userId: 'bob', flashId: '00000004aa' },
			{ id: '00000004ll', userId: 'alice', flashId: '00000003aa' },
		]);
		const actorId = sample.actor === undefined ? 'bob' : sample.actor;
		const expected = await source(sample.operation, sample.input, actorId);
		const response = await request(sample.operation === 'users' ? 'users/flashs' : `flash/${sample.operation}`, sample.input, actorId ? tokens[actorId as keyof typeof tokens] : null);
		if ('error' in expected) {
			expect(response.status).toBe(400); expect((await response.json()).error).toMatchObject(expected.error!);
		} else {
			expect(response.status).toBe(200); expect(withoutUser(await response.json())).toEqual(withoutUser(expected.result));
		}
	});
}

test('like and unlike match pinned errors, private access, saved rows and count after ordinary retries', async () => {
	for (const operation of ['like', 'unlike'] as const) {
		for (const [flashId, actorId, preliked] of [
			['missing', 'bob', false], ['00000001aa', 'alice', false], ['00000004aa', 'bob', false], ['00000001aa', 'bob', true],
		] as const) {
			await reset();
			if (preliked) {
				await resources.dataSource.getRepository(MiFlashLike).insert({ id: 'existing', userId: actorId, flashId });
			}
			const expected = await source(operation, { flashId }, actorId);
			const sourceRows = await resources.dataSource.getRepository(MiFlashLike).find();
			const sourceFlash = await resources.dataSource.getRepository(MiFlash).findOneBy({ id: flashId });
			await reset();
			if (preliked) {
				await resources.dataSource.getRepository(MiFlashLike).insert({ id: 'existing', userId: actorId, flashId });
			}
			const response = await request(`flash/${operation}`, { flashId }, tokens[actorId]);
			if ('error' in expected) {
				expect(response.status).toBe(400); expect((await response.json()).error).toMatchObject(expected.error!);
			} else {
				expect(response.status).toBe(204);
			}
			await drainHttpAppWork(app);
			const rows = await resources.dataSource.getRepository(MiFlashLike).find();
			expect(rows.map(({ flashId, userId }) => ({ flashId, userId }))).toEqual(sourceRows.map(({ flashId, userId }) => ({ flashId, userId })));
			expect((await resources.dataSource.getRepository(MiFlash).findOneBy({ id: flashId }))?.likedCount).toBe(sourceFlash?.likedCount);
			if (!('error' in expected)) {
				const retry = await request(`flash/${operation}`, { flashId }, tokens[actorId]); expect((await retry.json()).error.code).toBe(operation === 'like' ? 'ALREADY_LIKED' : 'NOT_LIKED');
			}
		}
	}
});

test('credentials, scope, suspended and moved precedence match endpoint metadata', async () => {
	await reset();
	for (const [operation, kind] of [['my', 'read:flash'], ['my-likes', 'read:flash-likes'], ['like', 'write:flash-likes'], ['unlike', 'write:flash-likes']] as const) {
		expect(pinned.endpoints[operation].meta.kind).toBe(kind);
		expect((await (await request(`flash/${operation}`, {}, null)).json()).error.code).toBe('CREDENTIAL_REQUIRED');
		expect((await (await request(`flash/${operation}`, {}, 'invalidtoken')).json()).error.code).toBe('AUTHENTICATION_FAILED');
		if (operation !== 'my') {
			expect((await (await request(`flash/${operation}`, {}, 'readonlytoken')).json()).error.code).toBe('PERMISSION_DENIED');
		}
	}
	const users = resources.dataSource.getRepository(MiUser);
	await users.update('bob', { isSuspended: true, movedToUri: 'https://else.test/user' });
	try {
		expect((await (await request('flash/like', {}, 'readonlytoken')).json()).error.code).toBe('YOUR_ACCOUNT_SUSPENDED');
		expect((await request('flash/featured')).status).toBe(200);
		await users.update('bob', { isSuspended: false });
		expect((await (await request('flash/like', {}, 'readonlytoken')).json()).error.code).toBe('YOUR_ACCOUNT_MOVED');
		expect((await request('flash/my')).status).toBe(200);
	} finally {
		await users.update('bob', { isSuspended: false, movedToUri: null });
	}
});

test('failed save and delete leave count unchanged; count failure retains saved like and retry result', async () => {
	await reset();
	const flashes = resources.dataSource.getRepository(MiFlash);
	const likes = resources.dataSource.getRepository(MiFlashLike);
	await resources.dataSource.query(`CREATE FUNCTION reject_flash_like() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'save rejected'; END $$`);
	await resources.dataSource.query('CREATE TRIGGER reject_flash_like BEFORE INSERT ON flash_like FOR EACH ROW EXECUTE FUNCTION reject_flash_like()');
	try {
		expect((await request('flash/like', { flashId: '00000001aa' })).status).toBe(500);
		expect(await likes.count()).toBe(0); expect((await flashes.findOneByOrFail({ id: '00000001aa' })).likedCount).toBe(3);
	} finally {
		await resources.dataSource.query('DROP TRIGGER reject_flash_like ON flash_like');
	}
	await likes.insert({ id: 'existing', flashId: '00000001aa', userId: 'bob' });
	await resources.dataSource.query('CREATE TRIGGER reject_flash_like BEFORE DELETE ON flash_like FOR EACH ROW EXECUTE FUNCTION reject_flash_like()');
	try {
		expect((await request('flash/unlike', { flashId: '00000001aa' })).status).toBe(500);
		expect(await likes.count()).toBe(1); expect((await flashes.findOneByOrFail({ id: '00000001aa' })).likedCount).toBe(3);
	} finally {
		await resources.dataSource.query('DROP TRIGGER reject_flash_like ON flash_like'); await resources.dataSource.query('DROP FUNCTION reject_flash_like()');
	}
	await likes.deleteAll();
	await resources.dataSource.query(`CREATE FUNCTION reject_flash_count() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'count rejected'; END $$`);
	await resources.dataSource.query('CREATE TRIGGER reject_flash_count BEFORE UPDATE ON flash FOR EACH ROW EXECUTE FUNCTION reject_flash_count()');
	try {
		expect((await request('flash/like', { flashId: '00000001aa' })).status).toBe(204); await drainHttpAppWork(app);
		expect(await likes.count()).toBe(1); expect((await flashes.findOneByOrFail({ id: '00000001aa' })).likedCount).toBe(3);
		expect((await (await request('flash/like', { flashId: '00000001aa' })).json()).error.code).toBe('ALREADY_LIKED');
		expect((await request('flash/unlike', { flashId: '00000001aa' })).status).toBe(204); await drainHttpAppWork(app);
		expect(await likes.count()).toBe(0); expect((await flashes.findOneByOrFail({ id: '00000001aa' })).likedCount).toBe(3);
	} finally {
		await resources.dataSource.query('DROP TRIGGER reject_flash_count ON flash'); await resources.dataSource.query('DROP FUNCTION reject_flash_count()');
	}
});

test('packMany material lookups remain bounded for 100 Flash rows and preserve per-row liked state', async () => {
	await reset();
	const rows = await resources.dataSource.getRepository(MiFlash).find();
	await resources.dataSource.getRepository(MiFlashLike).insert({ id: 'batchlike', flashId: rows[0].id, userId: 'bob' });
	const codec = createIdCodec('aidx');
	const store = createFlashListStore(resources.dataSource.manager, codec.newId, { url: database.config.url, createdAtFromId: codec.createdAtFromId });
	const logger = resources.dataSource.logger;
	const previous = logger.logQuery;
	let queries = 0;
	logger.logQuery = () => {
		queries++;
	};
	try {
		await store.loadMany([rows[0]], 'bob', 0);
		const singleQueries = queries; queries = 0;
		const many = Array.from({ length: 100 }, (_, i) => ({ ...rows[i % rows.length], id: i === 0 ? rows[0].id : `batch${i}` }));
		const result = await store.loadMany(many, 'bob', 0);
		expect(queries).toBe(singleQueries); expect(queries).toBeLessThanOrEqual(8);
		expect(result.size).toBe(100); expect(result.get(rows[0].id)?.isLiked).toBe(true);
		expect(result.get('batch1')?.isLiked).toBe(false);
		expect(result.get('batch99')?.user.id).toBe('alice');
		await resources.dataSource.getRepository(MiFlash).insert(Array.from({ length: 100 }, (_, index) => ({ ...rows[0], id: '0000000a' + index.toString(36).padStart(8, '0'), visibility: 'public' as const, likedCount: 1 })));
		queries = 0;
		expect((await ids('flash/featured', { limit: 1 })).length).toBe(1);
		const oneHttpQueries = queries; queries = 0;
		expect((await ids('flash/featured', { limit: 100 })).length).toBe(100);
		expect(queries).toBeLessThanOrEqual(oneHttpQueries + 2);
		expect(queries).toBeLessThan(30);
		await resources.dataSource.getRepository(MiFlashLike).insert(Array.from({ length: 100 }, (_, index) => ({ id: 'batchlike' + index.toString(36).padStart(4, '0'), flashId: '0000000a' + index.toString(36).padStart(8, '0'), userId: 'bob' })));
		queries = 0;
		expect((await ids('flash/my-likes', { limit: 1 })).length).toBe(1);
		const oneLikeQueries = queries; queries = 0;
		expect((await ids('flash/my-likes', { limit: 100 })).length).toBe(100);
		expect(queries).toBeLessThanOrEqual(oneLikeQueries + 2);
		expect(queries).toBeLessThan(30);
	} finally {
		logger.logQuery = previous;
	}
});

test('list adapters return plain domain rows and retain joined private Flash data and like identity', async () => {
	await reset();
	await resources.dataSource.getRepository(MiFlash).update('00000004aa', { permissions: ['read:account'] });
	await resources.dataSource.getRepository(MiFlashLike).insert({ id: 'joinedlike', flashId: '00000004aa', userId: 'bob' });
	const codec = createIdCodec('aidx');
	const store = createFlashListStore(resources.dataSource.manager, codec.newId, { url: database.config.url, createdAtFromId: codec.createdAtFromId });
	for (const operation of ['featured', 'my-likes'] as const) {
		const results = await store.list(operation, { limit: 100 }, 'bob');
		expect(results.length).toBeGreaterThan(0);
		for (const { row } of results) {
			expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
			expect(Object.keys(row).sort()).toEqual(['id', 'userId', 'updatedAt', 'title', 'summary', 'script', 'permissions', 'likedCount', 'visibility'].sort());
		}
		if (operation === 'my-likes') {
			expect(results).toMatchObject([{ likeId: 'joinedlike', row: { id: '00000004aa', userId: 'alice', visibility: 'private', permissions: ['read:account'] } }]);
		}
	}
	const like = await store.findLike('00000004aa', 'bob');
	expect(like).toEqual({ id: 'joinedlike' });
	expect(Object.getPrototypeOf(like)).toBe(Object.prototype);
});

test('batched my-likes derives current viewer state after selecting joined rows, including a removed like', async () => {
	await reset();
	await resources.dataSource.getRepository(MiFlashLike).insert([
		{ id: 'selectedlike', flashId: '00000004aa', userId: 'bob' },
		{ id: 'keptlike', flashId: '00000001aa', userId: 'bob' },
	]);
	const codec = createIdCodec('aidx');
	const store = createFlashListStore(resources.dataSource.manager, codec.newId, { url: database.config.url, createdAtFromId: codec.createdAtFromId });
	const selected = await store.list('my-likes', { limit: 100 }, 'bob');
	await resources.dataSource.getRepository(MiFlashLike).delete('selectedlike');
	await resources.dataSource.getRepository(MiFlash).delete('00000004aa');
	const materials = await store.loadMany(selected.map(({ row }) => row), 'bob', Date.now());
	expect(selected.map(({ likeId }) => likeId).sort()).toEqual(['keptlike', 'selectedlike']);
	expect(materials.get('00000004aa')?.isLiked).toBe(false);
	expect(materials.get('00000001aa')?.isLiked).toBe(true);
	const otherViewer = await store.loadMany(selected.map(({ row }) => row), 'alice', Date.now());
	expect(otherViewer.get('00000001aa')?.isLiked).toBe(false);
	const anonymous = await store.loadMany(selected.map(({ row }) => row), null, Date.now());
	expect(anonymous.get('00000001aa')).not.toHaveProperty('isLiked');
	const flashEntityService = {
		flashsRepository: resources.dataSource.getRepository(MiFlash), flashLikesRepository: resources.dataSource.getRepository(MiFlashLike),
		idService: { parse: (id: string) => ({ date: new Date(codec.createdAtFromId(id)) }) },
		userEntityService: { pack: async (id: string) => ({ id }) }, pack: pinned.pack,
	};
	for (const [viewerId, loaded] of [['bob', materials], ['alice', otherViewer], [null, anonymous]] as const) {
		for (const { row, likeId } of selected) {
			const packed = await pinned.packLike.call({ flashEntityService }, { id: likeId, flashId: row.id, flash: row }, viewerId ? { id: viewerId } : null);
			expect(packed.flash.isLiked).toBe(loaded.get(row.id)?.isLiked);
			expect(packed.flash.title).toBe(row.title);
		}
	}
});
