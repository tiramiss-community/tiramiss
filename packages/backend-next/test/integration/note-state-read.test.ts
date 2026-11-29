/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiAccessToken, MiEmoji, MiFollowing, MiMeta, MiNote, MiNoteFavorite, MiNoteThreadMuting, MiUser } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import corpus from '../../../../docs/superpowers/compatibility/note-state-read/corpus.json' with { type: 'json' };
import observations from '../../../../docs/superpowers/compatibility/note-state-read/observations.json' with { type: 'json' };
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let server: Server;
let url: string;

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('note-state-read-test', () => {}));
	await resources.dataSource.getRepository(MiUser).insert(['viewer', 'other', 'author', 'remote'].map(id => ({ id, username: id, usernameLower: id, token: `${id}token12345`, ...(id === 'remote' ? { host: 'remote.test' } : {}) })));
	await resources.dataSource.getRepository(MiAccessToken).insert([
		{ id: 'read', userId: 'viewer', token: 'accountreadtoken123', hash: 'accountreadtoken123', permission: ['read:account'] },
		{ id: 'denied', userId: 'viewer', token: 'favoritesreadtoken', hash: 'favoritesreadtoken', permission: ['read:favorites'] },
	]);
	server = await listenHttp(createBackendHttpApp(resources, database.config), { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	await resources?.close();
	await database?.close();
});

async function request(operation: string, input: object, token: string | null = 'viewertoken12345') {
	return fetch(`${url}/api/notes/${operation}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: token, ...input }) });
}

for (const item of corpus.cases) {
	test(`listening HTTP/PG/Redis match pinned behavior without changing storage: ${item.id}`, async () => {
		const data = item as typeof item & { note?: Partial<MiNote> | null; favorites?: { id: string; userId: string; noteId: string }[]; mutings?: { id: string; userId: string; threadId: string }[]; buffering?: boolean; deltas?: Record<string, number | string>; following?: boolean; emoji?: boolean; authorSignin?: boolean; fail?: string; ugc?: string };
		const source = resources.dataSource;
		await source.getRepository(MiNote).createQueryBuilder().delete().execute();
		await source.getRepository(MiNoteThreadMuting).createQueryBuilder().delete().execute();
		await source.getRepository(MiFollowing).createQueryBuilder().delete().execute();
		await source.getRepository(MiEmoji).createQueryBuilder().delete().execute();
		await source.getRepository(MiUser).update('author', { requireSigninToViewContents: data.authorSignin ?? false });
		await source.getRepository(MiMeta).createQueryBuilder().update().set( { ugcVisibilityForVisitor: (data.ugc ?? 'public') as MiMeta['ugcVisibilityForVisitor'], enableReactionsBuffering: data.buffering ?? false }).execute();
		if (data.note !== null) {
			await source.getRepository(MiNote).insert({ id: 'targetnote', userId: 'author', text: 'unchanged', visibility: 'public', ...data.note });
		}
		if (data.favorites?.length) {
			await source.getRepository(MiNoteFavorite).insert(data.favorites);
		}
		if (data.mutings?.length) {
			await source.getRepository(MiNoteThreadMuting).insert(data.mutings);
		}
		if (data.following) {
			await source.getRepository(MiFollowing).insert({ id: 'following', followerId: 'viewer', followeeId: 'author' });
		}
		if (data.emoji) {
			await source.getRepository(MiEmoji).insert({ id: 'emoji', name: 'wave', host: 'emoji.test', originalUrl: 'https://emoji.test/wave.png' });
		}
		const deltaKey = 'reactionsBufferDeltas:targetnote';
		const pairsKey = 'reactionsBufferPairs:targetnote';
		await resources.reactionsRedis.del(deltaKey, pairsKey);
		if (data.deltas) {
			await resources.reactionsRedis.hset(deltaKey, data.deltas);
		}
		await resources.reactionsRedis.zadd(pairsKey, 1, 'viewer/like');
		const before = await source.query('SELECT row_to_json(n) AS row FROM note n ORDER BY id');
		const favorites = await source.getRepository(MiNoteFavorite).find();
		const mutings = await source.getRepository(MiNoteThreadMuting).find();
		const deltas = await resources.reactionsRedis.hgetall(deltaKey);
		const pairs = await resources.reactionsRedis.zrange(pairsKey, 0, -1, 'WITHSCORES');
		if (data.fail === 'buffer') {
			await resources.reactionsRedis.del(deltaKey);
			await resources.reactionsRedis.set(deltaKey, 'wrong-type');
		} else if (data.fail === 'note') {
			await source.query('ALTER TABLE note RENAME TO note_unavailable');
		}
		let response: Response;
		try {
			const viewer = 'viewer' in data ? data.viewer : 'viewer';
			response = await request(data.operation, data.input ?? (data.operation === 'state' ? { noteId: 'targetnote' } : { noteIds: ['targetnote'] }), viewer === null ? null : `${viewer}token12345`);
		} finally {
			if (data.fail === 'note') {
				await source.query('ALTER TABLE note_unavailable RENAME TO note');
			}
		}
		const observed = observations.cases.find(value => value.id === data.id)!;
		expect(response.status).toBe(observed.status);
		const body = await response.json();
		if ('error' in observed) {
			expect(body.error.code).toBe(observed.error);
		} else {
			expect(body).toEqual(observed.result);
		}
		expect(await source.query('SELECT row_to_json(n) AS row FROM note n ORDER BY id')).toEqual(before);
		expect(await source.getRepository(MiNoteFavorite).find()).toEqual(favorites);
		expect(await source.getRepository(MiNoteThreadMuting).find()).toEqual(mutings);
		if (data.fail === 'buffer') {
			expect(await resources.reactionsRedis.get(deltaKey)).toBe('wrong-type');
		} else {
			expect(await resources.reactionsRedis.hgetall(deltaKey)).toEqual(deltas);
		}
		expect(await resources.reactionsRedis.zrange(pairsKey, 0, -1, 'WITHSCORES')).toEqual(pairs);
	});
}

test('state enforces read:account and suspension while public bulk accepts authenticated callers without scopes', async () => {
	await resources.dataSource.getRepository(MiNote).upsert({ id: 'targetnote', userId: 'author', visibility: 'public' }, ['id']);
	for (const [token, status, code] of [['accountreadtoken123', 200, null], ['favoritesreadtoken', 403, 'PERMISSION_DENIED'], ['invalidtoken12345', 401, 'AUTHENTICATION_FAILED']] as const) {
		const response = await request('state', { noteId: 'targetnote' }, token);
		expect(response.status).toBe(status);
		if (code) {
			expect((await response.json()).error.code).toBe(code);
		}
	}
	await resources.dataSource.getRepository(MiUser).update('viewer', { isSuspended: true });
	try {
		expect((await (await request('state', { noteId: 'targetnote' })).json()).error.code).toBe('YOUR_ACCOUNT_SUSPENDED');
		expect((await request('show-partial-bulk', { noteIds: ['targetnote'] }, 'favoritesreadtoken')).status).toBe(200);
	} finally {
		await resources.dataSource.getRepository(MiUser).update('viewer', { isSuspended: false });
	}
});

test('bulk resolves hundreds of shared reaction emoji keys across 100 notes without exhausting PG bind parameters', async () => {
	const source = resources.dataSource;
	await source.getRepository(MiMeta).createQueryBuilder().update().set({ enableReactionsBuffering: false }).execute();
	await source.getRepository(MiNote).createQueryBuilder().delete().execute();
	await source.getRepository(MiEmoji).createQueryBuilder().delete().execute();
	const reactions = Object.fromEntries(Array.from({ length: 400 }, (_, index) => [`:wave${index}@emoji.test:`, 1]));
	const ids = Array.from({ length: 100 }, (_, index) => `target${index}`);
	await source.getRepository(MiNote).insert(ids.map(id => ({ id, userId: 'author', visibility: 'public' as const, reactions })));
	await source.getRepository(MiEmoji).insert(Array.from({ length: 400 }, (_, index) => ({ id: `emoji${index}`, name: `wave${index}`, host: 'emoji.test', originalUrl: `https://emoji.test/${index}.png` })));
	const response = await request('show-partial-bulk', { noteIds: ids });
	expect(response.status).toBe(200);
	const result = await response.json();
	expect(result).toHaveLength(100);
	for (const row of result) {
		expect(Object.keys(row.reactions)).toHaveLength(400);
		expect(Object.keys(row.reactionEmojis)).toHaveLength(400);
		expect(row.reactionEmojis['wave399@emoji.test']).toBe('https://emoji.test/399.png');
	}
});
