/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiAccessToken, MiDriveFile, MiMeta, MiNote, MiRoleAssignment } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { listenHttp, closeHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import type { Server } from 'node:http';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let seed: Awaited<ReturnType<typeof seedRoleHttp>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let origin: string;
beforeAll(async () => {
	database = await createTestDatabase();
	database.config.redisForReactions = { ...database.config.redis, db: 3 };
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('attached-notes', () => {}));
	seed = await seedRoleHttp(resources.dataSource);
	await resources.dataSource.getRepository(MiMeta).update('singleton', { enableReactionsBuffering: true });
	await resources.dataSource.getRepository(MiDriveFile).insert({ id: '0000000000000001', userId: seed.actors.ordinary.id, storedInternal: true, name: 'file', type: 'image/png', md5: 'md5', size: 1, url: 'https://file' });
	await resources.dataSource.getRepository(MiNote).insert({ id: '0000000000000002', userId: seed.actors.ordinary.id, text: 'attached', visibility: 'public', fileIds: ['0000000000000001'] });
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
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

async function call(input: object, token: string | null = seed.actors.ordinary.token) {
	return fetch(`${origin}/api/drive/files/attached-notes`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(input) });
}

test('ordinary HTTP composition exposes attached-notes with the pinned missing-file error', async () => {
	const response = await call({ fileId: 'missing' });
	expect(response.status).toBe(400);
	expect(await response.json()).toHaveProperty('error.id', 'c118ece3-2e4b-4296-99d1-51756e32d232');
});
test('credential, suspension and read:drive scope precede input validation', async () => {
	expect((await call({ limit: 0 }, null)).status).toBe(401);
	expect(await (await call({ limit: 0 }, seed.actors.suspended.token)).json()).toHaveProperty('error.code', 'YOUR_ACCOUNT_SUSPENDED');
	expect((await call({ limit: 0 }, seed.actors.ordinaryNoScope.token)).status).toBe(403);
	await resources.dataSource.getRepository(MiAccessToken).insert({ id: seed.codec.newId(Date.now()), userId: seed.actors.ordinary.id, token: 'attached-read', hash: 'attached-read-hash', permission: ['read:drive'] });
	const response = await call({ fileId: '0000000000000001' }, 'attached-read');
	expect(response.status).toBe(200);
	expect((await response.json()).map((n: { id: string }) => n.id)).toEqual(['0000000000000002']);
});
test('current moderator permission bypasses ownership, and expiration removes that permission', async () => {
	const input = { fileId: '0000000000000001' };
	expect((await call(input, seed.actors.moderator.token)).status).toBe(200);
	await resources.dataSource.getRepository(MiRoleAssignment).update({ userId: seed.actors.moderator.id }, { expiresAt: new Date(0) });
	try {
		const response = await call(input, seed.actors.moderator.token);
		expect(response.status).toBe(400);
		expect(await response.json()).toHaveProperty('error.code', 'NO_SUCH_FILE');
	} finally {
		await resources.dataSource.getRepository(MiRoleAssignment).update({ userId: seed.actors.moderator.id }, { expiresAt: null });
	}
});
test('the ordinary route reads configured reaction Redis and preserves the viewer reaction', async () => {
	const id = '0000000000000002';
	await resources.reactionsRedis.hset(`reactionsBufferDeltas:${id}`, '👍', 1);
	await resources.reactionsRedis.zadd(`reactionsBufferPairs:${id}`, 1, `${seed.actors.ordinary.id}/👍`);
	try {
		const response = await call({ fileId: '0000000000000001' });
		expect(response.status).toBe(200);
		expect((await response.json())[0]).toMatchObject({ reactions: { '👍': 1 }, reactionCount: 1, myReaction: '👍' });
	} finally {
		await resources.reactionsRedis.del(`reactionsBufferDeltas:${id}`, `reactionsBufferPairs:${id}`);
	}
});
test('database read failures return 500 and leave persisted note/file rows unchanged', async () => {
	const files = await resources.dataSource.getRepository(MiDriveFile).find();
	const notes = await resources.dataSource.getRepository(MiNote).find();
	for (const table of ['note', 'drive_file']) {
		await resources.dataSource.query(`ALTER TABLE ${table} RENAME TO ${table}_508_unavailable`);
		try {
			const response = await call({ fileId: '0000000000000001' });
			expect(response.status).toBe(500);
			expect(await response.json()).toHaveProperty('error.code', 'INTERNAL_ERROR');
		} finally {
			await resources.dataSource.query(`ALTER TABLE ${table}_508_unavailable RENAME TO ${table}`);
		}
	}
	expect(await resources.dataSource.getRepository(MiDriveFile).find()).toEqual(files);
	expect(await resources.dataSource.getRepository(MiNote).find()).toEqual(notes);
});
test('a maximum 100-item page packs 200 distinct reply/renote references without truncation', async () => {
	const notes = resources.dataSource.getRepository(MiNote);
	const now = Date.now();
	const references = Array.from({ length: 200 }, (_, i) => ({ id: seed.codec.newId(now + i), userId: seed.actors.ordinary.id, visibility: 'public' as const, text: `reference${i}` }));
	const roots = Array.from({ length: 100 }, (_, i) => ({ id: seed.codec.newId(now + 200 + i), userId: seed.actors.ordinary.id, visibility: 'public' as const, text: `root${i}`, fileIds: ['0000000000000001'], replyId: references[i * 2].id, replyUserId: seed.actors.ordinary.id, renoteId: references[i * 2 + 1].id, renoteUserId: seed.actors.ordinary.id }));
	await notes.insert(references);
	await notes.insert(roots);
	try {
		const response = await call({ fileId: '0000000000000001', limit: 100 });
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.map((n: { id: string }) => n.id)).toEqual(roots.map(n => n.id).reverse());
		for (const [index, note] of body.entries()) {
			const i = 99 - index;
			expect(note.reply).toMatchObject({ id: references[i * 2].id, text: `reference${i * 2}` });
			expect(note.renote).toMatchObject({ id: references[i * 2 + 1].id, text: `reference${i * 2 + 1}` });
		}
	} finally {
		await notes.delete(roots.map(n => n.id));
		await notes.delete(references.map(n => n.id));
	}
});
