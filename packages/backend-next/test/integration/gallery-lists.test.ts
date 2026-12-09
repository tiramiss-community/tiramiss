/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { MiGalleryPost, MiGalleryLike, MiUser, MiAccessToken, MiDriveFile } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createTestLogger } from '../helpers/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { loadPinnedGalleryLists } from '../helpers/pinned-gallery-lists.js';
import { createGalleryRanking } from '../../src/platform/gallery-ranking.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import type { Server } from 'node:http';
const pinned = loadPinnedGalleryLists();
const codec = createIdCodec('aidx');
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let url: string;
const tokens = { alice: 'alicetoken123456', bob: 'bobtoken12345678' };
const posts = () => resources.dataSource.getRepository(MiGalleryPost);
const likes = () => resources.dataSource.getRepository(MiGalleryLike);
const paths = { like: 'gallery/posts/like', unlike: 'gallery/posts/unlike', featured: 'gallery/featured', popular: 'gallery/popular', posts: 'gallery/posts', my: 'i/gallery/posts', likes: 'i/gallery/likes', users: 'users/gallery/posts' };
beforeAll(async () => {
	database = await createTestDatabase(); await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createTestLogger('gallery-lists'));
	await resources.dataSource.getRepository(MiUser).insert(Object.entries(tokens).map(([id, token]) => ({ id, username: id, usernameLower: id, token })));
	await resources.dataSource.getRepository(MiAccessToken).insert([
		{ id: 'read', token: 'readonlytoken', hash: 'readonlytoken', userId: 'bob', permission: ['read:gallery'] },
		{ id: 'readlikes', token: 'readlikestoken', hash: 'readlikestoken', userId: 'bob', permission: ['read:gallery-likes'] },
		{ id: 'write', token: 'writelikestoken', hash: 'writelikestoken', userId: 'bob', permission: ['write:gallery-likes'] },
	]);
	app = createBackendHttpApp(resources, database.config); server = await listenHttp(app, { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
	try {
		if (server) {
			await closeHttp(server);
		}
	} finally {
		try {
			if (app) {
				await drainHttpAppWork(app);
			}
		} finally {
			try {
				await resources?.close();
			} finally {
				await database?.close();
			}
		}
	}
});

async function request(operation: keyof typeof paths, input: object = {}, token: string | null = tokens.bob) {
	return fetch(`${url}/api/${paths[operation]}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, ...(token ? { i: token } : {}) }) });
}

async function reset() {
	await drainHttpAppWork(app); await posts().deleteAll();
	await posts().insert(Array.from({ length: 13 }, (_, i) => ({ id: `000000${String(i + 1).padStart(2, '0')}aa`, userId: i === 12 ? 'bob' : 'alice', updatedAt: new Date(i * 1000), title: `post${i}`, description: null, fileIds: [], tags: [], isSensitive: false, likedCount: i })));
	await likes().insert([{ id: 'like01', postId: '00000001aa', userId: 'bob' }, { id: 'like02', postId: '00000003aa', userId: 'bob' }, { id: 'like03', postId: '00000002aa', userId: 'alice' }]);
}

async function source(operation: keyof typeof paths, input: object, actorId: string | null, state: Record<string, any> = {}) {
	const pending: Promise<unknown>[] = [];
	const repository = posts();
	const galleryPostsRepository = new Proxy(repository, { get(target, name) {
		if (name === 'increment' || name === 'decrement') {
			return (...args: Parameters<typeof repository.increment>) => {
				const task = target[name](...args); pending.push(task); return task;
			};
		}
		const value = Reflect.get(target, name); return typeof value === 'function' ? value.bind(target) : value;
	} });
	const galleryLikesRepository = likes();
	const idService = { gen: (at?: number) => at === undefined ? 'newlike' : codec.newId(at), parse: (id: string) => ({ date: new Date(codec.createdAtFromId(id)) }) };
	const queryService = { idService, makePaginationQuery: pinned.makePaginationQuery };
	const featuredService = { redisClient: resources.redis, ...pinned.ranking };
	const userEntityService = { pack: async (user: any) => ({ id: typeof user === 'string' ? user : user.id }), packMany: async (users: any[]) => users.map(user => ({ id: typeof user === 'string' ? user : user.id })) };
	const galleryPostEntityService: any = { galleryPostsRepository, galleryLikesRepository, idService, userEntityService, driveFileEntityService: { packManyByIds: async () => [] }, pack: pinned.pack, packMany: pinned.packMany };
	const galleryLikeEntityService: any = { galleryLikesRepository, galleryPostEntityService, pack: pinned.packLike, packMany: pinned.packLikes };
	const endpoint = pinned.endpoints[operation]; const ps = structuredClone(input);
	if (!endpoint.validate(ps)) {
		return { error: { code: 'INVALID_PARAM' } };
	}
	try {
		const result = await endpoint.run.call({ galleryPostsRepository, galleryLikesRepository, idService, queryService, featuredService, galleryPostEntityService, galleryLikeEntityService, galleryPostsRankingCache: [], galleryPostsRankingCacheLastFetchedAt: 0, ...state }, ps, actorId ? { id: actorId } : null);
		await Promise.all(pending);
		return { result: JSON.parse(JSON.stringify(result ?? null)) };
	} catch (error: any) {
		if (error.code && error.id) {
			return { error: { code: error.code, id: error.id } };
		} throw error;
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

for (const operation of ['posts', 'my', 'likes', 'users', 'popular'] as const) {
	test(`${operation}: normal HTTP/PG output matches literal pinned endpoint and packers`, async () => {
		await reset();
		for (const input of [{ userId: 'alice' }, { userId: 'missing' }, { userId: 'alice', limit: 2 }, { userId: 'alice', sinceId: '00000002aa' }, { userId: 'alice', untilId: '00000006aa' }, { userId: 'alice', sinceId: '00000002aa', untilId: '00000006aa' }, { userId: 'alice', sinceDate: 946684800015, untilDate: 946684800040 }, { userId: 'alice', sinceDate: 0 }, { userId: 'alice', limit: 0 }]) {
			const expected = await source(operation, input, 'bob');
			const response = await request(operation, input);
			const actual = await response.json();
			if (expected.error) {
				expect(response.status).toBe(400); expect(actual.error.code).toBe(expected.error.code);
			} else {
				expect(response.status, JSON.stringify(actual)).toBe(200); expect(withoutUser(actual)).toEqual(withoutUser(expected.result));
			}
		}
		if (operation !== 'my' && operation !== 'likes') {
			const response = await request(operation, { userId: 'alice' }, null);
			expect(withoutUser(await response.json())).toEqual(withoutUser((await source(operation, { userId: 'alice' }, null)).result));
		}
	});
}
test('mutation errors and repeat operations match source; saves change count and create no notification', async () => {
	for (const [operation, postId, code] of [['like', 'missing', 'NO_SUCH_POST'], ['unlike', 'missing', 'NO_SUCH_POST'], ['like', '00000013aa', 'YOUR_POST'], ['like', '00000001aa', 'ALREADY_LIKED'], ['unlike', '00000002aa', 'NOT_LIKED']] as const) {
		await reset(); const expected = await source(operation, { postId }, 'bob');
		const response = await request(operation, { postId }); expect(response.status).toBe(400);
		expect((await response.json()).error).toMatchObject({ ...expected.error, code });
	}
	await reset();
	const notificationCount = await resources.dataSource.query('SELECT count(*) AS count FROM backend_internal.notification');
	for (const operation of ['like', 'unlike', 'like'] as const) {
		const response = await request(operation, { postId: '00000002aa' }, 'writelikestoken'); expect(response.status).toBe(204);
		await drainHttpAppWork(app);
		expect(await likes().existsBy({ postId: '00000002aa', userId: 'bob' })).toBe(operation === 'like');
		expect((await posts().findOneByOrFail({ id: '00000002aa' })).likedCount).toBe(operation === 'like' ? 2 : 1);
	}
	expect(await resources.dataSource.query('SELECT count(*) AS count FROM backend_internal.notification')).toEqual(notificationCount);
});
test('credential, scope, suspension and moved rules precede input; moved read remains allowed', async () => {
	await reset();
	for (const operation of ['like', 'unlike', 'my', 'likes'] as const) {
		expect((await request(operation, {}, null)).status).toBe(401);
		expect((await request(operation, {}, 'invalid')).status).toBe(401);
	}
	expect((await request('like', {}, 'readonlytoken')).status).toBe(403);
	expect((await request('likes', {}, 'readonlytoken')).status).toBe(403);
	expect((await request('my', {}, 'readlikestoken')).status).toBe(403);
	expect((await request('my', {}, 'readonlytoken')).status).toBe(200);
	expect((await request('likes', {}, 'readlikestoken')).status).toBe(200);
	await resources.dataSource.getRepository(MiUser).update('bob', { isSuspended: true, movedToUri: 'https://moved.test/u' });
	try {
		expect((await (await request('like', {})).json()).error.code).toBe('YOUR_ACCOUNT_SUSPENDED');
	} finally {
		await resources.dataSource.getRepository(MiUser).update('bob', { isSuspended: false });
	}
	try {
		for (const operation of ['like', 'unlike'] as const) {
			expect((await (await request(operation, {})).json()).error.code).toBe('YOUR_ACCOUNT_MOVED');
		}
		expect((await request('my')).status).toBe(200); expect((await request('likes')).status).toBe(200);
	} finally {
		await resources.dataSource.getRepository(MiUser).update('bob', { movedToUri: null });
	}
	for (const path of Object.values(paths)) {
		expect((await fetch(`${url}/api/${path}`)).status).toBe(405);
	}
});
test('like insert/delete failure leaves count unchanged; count failure retains successful saved like', async () => {
	await reset();
	for (const [operation, event, postId] of [['like', 'INSERT', '00000002aa'], ['unlike', 'DELETE', '00000001aa']] as const) {
		await resources.dataSource.query('CREATE FUNCTION reject_gallery_like() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION \'save unavailable\'; END $$');
		await resources.dataSource.query(`CREATE TRIGGER reject_gallery_like BEFORE ${event} ON gallery_like FOR EACH ROW EXECUTE FUNCTION reject_gallery_like()`);
		try {
			expect((await request(operation, { postId })).status).toBe(500);
			await expect(source(operation, { postId }, 'bob')).rejects.toThrow('save unavailable');
			expect(await likes().existsBy({ postId, userId: 'bob' })).toBe(operation === 'unlike');
			expect((await posts().findOneByOrFail({ id: postId })).likedCount).toBe(operation === 'unlike' ? 0 : 1);
		} finally {
			await resources.dataSource.query('DROP TRIGGER reject_gallery_like ON gallery_like'); await resources.dataSource.query('DROP FUNCTION reject_gallery_like()');
		}
	}
	await resources.dataSource.query('CREATE FUNCTION reject_gallery_count() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION \'count unavailable\'; END $$');
	await resources.dataSource.query('CREATE TRIGGER reject_gallery_count BEFORE UPDATE ON gallery_post FOR EACH ROW EXECUTE FUNCTION reject_gallery_count()');
	try {
		expect((await request('like', { postId: '00000002aa' })).status).toBe(204); await drainHttpAppWork(app);
		expect(await likes().existsBy({ postId: '00000002aa', userId: 'bob' })).toBe(true);
		expect((await posts().findOneByOrFail({ id: '00000002aa' })).likedCount).toBe(1);
	} finally {
		await resources.dataSource.query('DROP TRIGGER reject_gallery_count ON gallery_post'); await resources.dataSource.query('DROP FUNCTION reject_gallery_count()');
	}
});
test('featured combines current/previous Redis windows, slices IDs before missing rows, and caches 30 minutes', async () => {
	await reset();
	const now = Date.now(); const window = Math.floor((now - Date.parse('2023-01-01T00:00:00Z')) / 259200000);
	const key = `featuredGalleryPostsRanking:${window}`;
	const prev = `featuredGalleryPostsRanking:${window - 1}`;
	await resources.redis.del(key, prev);
	await resources.redis.zadd(key, 8, '00000001aa', 5, '00000003aa', 0, 'zzmissing');
	await resources.redis.zadd(prev, 9, '00000002aa', 3, '00000001aa');
	const expected = await source('featured', {}, 'bob');
	const response = await request('featured'); expect(response.status).toBe(200);
	expect(withoutUser(await response.json())).toEqual(withoutUser(expected.result));
	expect(await (await request('featured', { limit: 1 })).json()).toEqual([]);
	expect(withoutUser(await (await request('featured', { untilId: '00000003aa', limit: 2 })).json())).toEqual(withoutUser((await source('featured', { untilId: '00000003aa', limit: 2 }, 'bob')).result));
	await resources.redis.del(key, prev);
	expect(withoutUser(await (await request('featured')).json())).toEqual(withoutUser(expected.result));
	let clock = now;
	const cached = createGalleryRanking(resources.redis, () => clock);
	expect(await cached.getRanking()).toEqual([]);
	await resources.redis.zadd(key, 1, '00000002aa');
	clock += 1799999; expect(await cached.getRanking()).toEqual([]);
	clock += 1; expect(await cached.getRanking()).toEqual(['00000002aa']);
});
test('recent likes update real ranking after save; Redis rejection retains like and skips count', async () => {
	await reset();
	const id = codec.newId(Date.now()); await posts().insert({ id, userId: 'alice', title: 'recent', updatedAt: new Date(), fileIds: [] });
	const window = Math.floor((Date.now() - Date.parse('2023-01-01T00:00:00Z')) / 259200000);
	const key = `featuredGalleryPostsRanking:${window}`;
	for (const [operation, score] of [['like', '1'], ['unlike', '0']] as const) {
		expect((await request(operation, { postId: id })).status).toBe(204); await drainHttpAppWork(app);
		expect(await resources.redis.zscore(key, id)).toBe(score);
		expect(await resources.redis.ttl(key)).toBeGreaterThan(777000);
	}
	const failure = vi.spyOn(resources.redis, 'multi').mockImplementationOnce(() => {
		throw Error('Redis unavailable');
	});
	try {
		expect((await request('like', { postId: id })).status).toBe(500);
		expect(await likes().existsBy({ postId: id, userId: 'bob' })).toBe(true);
		expect((await posts().findOneByOrFail({ id })).likedCount).toBe(0);
	} finally {
		failure.mockRestore();
	}
});

test('real Redis ranking reads and writes agree with the literal FeaturedService methods', async () => {
	const service: Record<string, any> = { redisClient: resources.redis, ...pinned.ranking };
	const adapter = createGalleryRanking(resources.redis, Date.now);
	const now = Date.now(); const window = Math.floor((now - Date.parse('2023-01-01T00:00:00Z')) / 259200000);
	const key = `featuredGalleryPostsRanking:${window}`;
	const previous = `featuredGalleryPostsRanking:${window - 1}`;
	await resources.redis.del(key, previous);
	await resources.redis.zadd(key, 0, 'zero', -2, 'negative', 7, 'overlap');
	await resources.redis.zadd(previous, 1, 'prior', 3, 'overlap');
	expect(await adapter.getRanking()).toEqual(await service.getGalleryPostsRanking(100));
	await adapter.updateRanking('adapter', 1);
	await service.updateGalleryPostsRanking('source', 1);
	expect(await resources.redis.zscore(key, 'adapter')).toBe(await resources.redis.zscore(key, 'source'));
	expect(await resources.redis.ttl(key)).toBeGreaterThan(777000);
	// An existing expiry survives later writes, including negative and zero scores.
	await resources.redis.expire(key, 120);
	await adapter.updateRanking('adapter', -1); await service.updateGalleryPostsRanking('source', -1);
	expect(await resources.redis.zscore(key, 'adapter')).toBe('0');
	expect(await resources.redis.ttl(key)).toBeLessThanOrEqual(120);
});

test('batch hydration preserves show materials and uses a constant number of SQL queries', async () => {
	await reset();
	await resources.dataSource.getRepository(MiDriveFile).insert({ id: 'batchFile', userId: 'alice', storedInternal: true, name: 'gallery.png', type: 'image/png', md5: '0'.repeat(32), size: 1, url: 'https://storage.test/gallery', webpublicUrl: 'https://storage.test/gallery-public', properties: { width: 10, height: 20, orientation: 6 }, requestIp: '192.0.2.1' });
	await posts().update('00000013aa', { fileIds: ['batchFile', 'missing'] });
	const { createGalleryListStore } = await import('../../src/platform/database/gallery-lists.js');
	const store = createGalleryListStore(resources.dataSource.manager, codec.newId, { url: database.config.url, ...database.config.noteMedia, createdAtFromId: codec.createdAtFromId });
	const rows = (await store.list('posts', { limit: 100 }, 'bob')).map(item => item.row);
	const query = vi.spyOn(resources.dataSource.logger, 'logQuery');
	expect(await store.loadMany([], 'bob', Date.now())).toEqual(new Map());
	expect(query).not.toHaveBeenCalled();
	const one = await store.loadMany(rows.slice(0, 1), 'bob', Date.now()); const count = query.mock.calls.length;
	query.mockClear();
	const all = await store.loadMany(rows, 'bob', Date.now());
	expect(query.mock.calls.length).toBe(count); expect(count).toBeLessThanOrEqual(10);
	query.mockRestore();
	expect(all.get(rows[0].id)).toEqual(one.get(rows[0].id));
	for (const row of rows) {
		const response = await fetch(`${url}/api/gallery/posts/show`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: tokens.bob, postId: row.id }) });
		const shown = await response.json();
		expect(all.get(row.id)).toEqual({ user: shown.user, files: shown.files, isLiked: shown.isLiked });
	}
});

test('parallel unlike preserves pinned source deletion/count/ranking results, including zero-row deletion', async () => {
	for (const mode of ['source', 'http'] as const) {
		await reset();
		const id = codec.newId(Date.now());
		await posts().insert({ id, userId: 'alice', title: 'parallel', updatedAt: new Date(), fileIds: [], likedCount: 1 });
		await likes().insert({ id: 'racinglike', postId: id, userId: 'bob' });
		const window = Math.floor((Date.now() - Date.parse('2023-01-01T00:00:00Z')) / 259200000);
		const key = `featuredGalleryPostsRanking:${window}`;
		await resources.redis.zadd(key, 1, id);
		const affected: number[] = [];
		const original = likes().delete.bind(likes());
		const deletion = vi.spyOn(likes(), 'delete').mockImplementation(async (...args) => {
			const result = await original(...args); affected.push(result.affected ?? 0); return result;
		});
		const blocker = resources.dataSource.createQueryRunner();
		await blocker.connect(); await blocker.startTransaction(); await blocker.query('LOCK TABLE gallery_like IN SHARE MODE');
		const calls = Array.from({ length: 2 }, () => mode === 'source' ? source('unlike', { postId: id }, 'bob') : request('unlike', { postId: id }));
		try {
			try {
				let waiting = 0; const deadline = Date.now() + 5000;
				while (waiting < 2 && Date.now() < deadline) {
					const [row] = await resources.dataSource.query('SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type=\'Lock\' AND query LIKE \'DELETE %gallery_like%\'');
					waiting = row.waiting;
					if (waiting < 2) {
						await new Promise(resolve => setTimeout(resolve, 10));
					}
				}
				expect(waiting).toBe(2);
			} finally {
				await blocker.commitTransaction(); await blocker.release();
			}
			const result = await Promise.all(calls);
			if (mode === 'http') {
				expect(result.map(value => (value as Response).status)).toEqual([204, 204]);
			} else {
				expect(result).toEqual([{ result: null }, { result: null }]);
			}
			await drainHttpAppWork(app);
			expect(affected.sort()).toEqual([0, 1]);
			expect(await likes().existsBy({ postId: id, userId: 'bob' })).toBe(false);
			expect((await posts().findOneByOrFail({ id })).likedCount).toBe(-1);
			expect(await resources.redis.zscore(key, id)).toBe('-1');
			expect((await (await request('unlike', { postId: id })).json()).error.code).toBe('NOT_LIKED');
		} finally {
			await Promise.allSettled(calls);
			deletion.mockRestore();
		}
	}
}, 20000);
