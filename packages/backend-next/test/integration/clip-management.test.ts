/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { Redis } from 'ioredis';
import { MiAccessToken, MiClip, MiClipNote, MiClipFavorite, MiMeta, MiNote, MiRole, MiRoleAssignment, MiUser } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { assertMigrationsApplied } from '../../src/platform/database/check-migrations.js';
import { assertSchemaMatches } from '../../src/platform/database/check-schema.js';
import { createTestLogger } from '../helpers/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import corpus from '../../../../docs/superpowers/compatibility/clip-management/corpus.json' with { type: 'json' };
import observations from '../../../../docs/superpowers/compatibility/clip-management/observations.json' with { type: 'json' };
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let subscriber: Redis;
const messages: Array<{
	channel: string;
	message: {
		type: string;
		body: unknown;
	};
}> = [];
beforeAll(async () => {
	database = await createTestDatabase();
	database.config.redisForPubsub = { ...database.config.redisForPubsub, port: Number(process.env.BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT ?? 56380) };
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createTestLogger('clip-test', () => { }));
	const manager = resources.dataSource.manager;
	await manager.getRepository(MiUser).insert([
		{ id: 'alice', username: 'alice', usernameLower: 'alice', token: 'alicetoken123456' },
		{ id: 'bob', username: 'bob', usernameLower: 'bob', token: 'bobtoken12345678' },
		{ id: 'carol', username: 'carol', usernameLower: 'carol' },
	]);
	await manager.getRepository(MiMeta).insert({ id: 'singleton' });
	await manager.getRepository(MiAccessToken).insert([
		{ id: 'read', userId: 'alice', token: 'readtoken123456789', hash: 'readtoken123456789', permission: ['read:account'] },
		{ id: 'write', userId: 'alice', token: 'writetoken12345678', hash: 'writetoken12345678', permission: ['write:account'] },
	]);
	await manager.getRepository(MiNote).insert([1, 2, 3].map(n => ({ id: `note${n}`, userId: 'alice', visibility: 'public' as const })));
	subscriber = new Redis(database.config.redisForPubsub);
	subscriber.on('message', (_channel, payload) => {
		const message = JSON.parse(payload);
		if (message.channel.startsWith('clipStream:')) {
			messages.push(message);
		}
	});
	await subscriber.subscribe(new URL(database.config.url).host);
});
afterAll(async () => {
	await subscriber?.quit();
	await resources?.close();
	await database?.close();
});

async function receivedUpdates(count: number) {
	await vi.waitFor(() => {
		expect(messages.filter(row => row.message.type === 'updated')).toHaveLength(count);
	}, { timeout: 2000, interval: 10 });
}

async function seed() {
	const manager = resources.dataSource.manager;
	await manager.getRepository(MiClip).createQueryBuilder().delete().execute();
	await manager.getRepository(MiClip).insert(corpus.rows.map(row => ({ ...row, lastClippedAt: row.lastClippedAt ? new Date(row.lastClippedAt) : null })));
	await manager.getRepository(MiClipFavorite).insert(corpus.rows.flatMap(row => ['bob', 'carol'].map(userId => ({ id: `${row.id}${userId}`, clipId: row.id, userId }))));
	await manager.getRepository(MiClipNote).insert(corpus.rows.flatMap(row => [1, 2, 3].map(n => ({ id: `${row.id}${n}`, clipId: row.id, noteId: `note${n}` }))));
	messages.length = 0;
}

async function withHttp(run: (call: (operation: string, body?: object, token?: string | null) => Promise<Response>, url: string) => Promise<void>) {
	const app = createBackendHttpApp(resources, database.config);
	const server = await listenHttp(app, { port: 0 });
	const url = `http://127.0.0.1:${(server.address() as {
		port: number;
	}).port}`;
	const call = (operation: string, body: object = {}, token: string | null = 'alicetoken123456') => fetch(`${url}/api/clips/${operation}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: token, ...body }) });
	try {
		await run(call, url);
	} finally {
		await closeHttp(server);
		await drainHttpAppWork(app);
	}
}

for (const item of corpus.cases) {
	if ('fail' in item) {
		continue;
	}
	test(`listening HTTP and saved PG rows match fixed source: ${item.id}`, async () => {
		await seed();
		await resources.dataSource.getRepository(MiMeta).update('singleton', { policies: { clipLimit: 'limit' in item ? item.limit : 5 } as never });
		const expected = observations.cases.find(value => value.id === item.id)!;
		await withHttp(async (call) => {
			const actorId = 'actorId' in item ? item.actorId : corpus.actorId;
			const token = actorId === null ? null : actorId === 'bob' ? 'bobtoken12345678' : 'alicetoken123456';
			const before = Date.now();
			const response = await call(item.operation, item.input, token);
			const body = response.status === 204 ? undefined : await response.json();
			const rows = await resources.dataSource.getRepository(MiClip).find({ order: { id: 'ASC' } });
			const createdId = rows.find(row => !corpus.rows.some(initial => initial.id === row.id))?.id;
			const normalize = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (key, value) => {
				if (value === createdId && createdId) {
					return corpus.newId;
				}
				if (key === 'createdAt') {
					return new Date(corpus.now).toISOString();
				}
				if (key === 'user') {
					return { id: value.id };
				}
				return value;
			}));
			if (expected.error) {
				expect(response.status, JSON.stringify(body)).toBe(400);
				expect(body.error).toMatchObject(expected.error);
			} else {
				expect(response.status, JSON.stringify(body)).toBe(item.operation === 'delete' ? 204 : 200);
				if ('result' in expected) {
					expect(body.createdAt).toBe(new Date(createIdCodec(database.config.id).createdAtFromId(body.id)).toISOString());
					expect(body.user.username).toBe(actorId === 'bob' || item.input.clipId === 'public' ? 'bob' : 'alice');
					expect(normalize(body)).toEqual(expected.result);
				}
			}
			if (createdId) {
				expect(createIdCodec(database.config.id).createdAtFromId(createdId)).toBeGreaterThanOrEqual(before);
			}
			const fields = Object.keys(corpus.rows[0]);
			const actual = rows.map(row => Object.fromEntries(fields.map(key => [key, row[key as keyof MiClip]])));
			const sort = (value: unknown) => (value as Array<{
				id: string;
			}>).sort((a, b) => a.id.localeCompare(b.id));
			expect(sort(normalize(actual))).toEqual(sort(structuredClone(expected.rows)));
		});
	});
}
test('token scopes, suspended/moved actor, role clipLimit', async () => {
	await seed();
	await withHttp(async (call, url) => {
		expect((await fetch(`${url}/api/clips/show?clipId=public`)).status).toBe(405);
		expect((await (await call('create', { name: 'x' }, null)).json()).error.code).toBe('CREDENTIAL_REQUIRED');
		expect((await (await call('create', { name: 'x' }, 'readtoken123456789')).json()).error.code).toBe('PERMISSION_DENIED');
		expect((await (await call('show', { clipId: 'public' }, 'writetoken12345678')).json()).error.code).toBe('PERMISSION_DENIED');
		await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: true });
		expect((await (await call('create', { name: 'x' })).json()).error.code).toBe('YOUR_ACCOUNT_SUSPENDED');
		expect((await call('show', { clipId: 'clip' })).status).toBe(200);
		await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false, movedToUri: 'https://other.test/user' });
		for (const operation of ['create', 'update']) {
			expect((await (await call(operation, { name: 'x', clipId: 'clip' })).json()).error.code).toBe('YOUR_ACCOUNT_MOVED');
		}
		await resources.dataSource.getRepository(MiUser).update('alice', { movedToUri: null });
		await resources.dataSource.getRepository(MiRole).insert({ id: 'cliprole', name: 'cliprole', description: '', updatedAt: new Date(), lastUsedAt: new Date(), policies: { clipLimit: { useDefault: false, priority: 1, value: 1 } } as never });
		await resources.dataSource.getRepository(MiRoleAssignment).insert({ id: 'clipassignment', userId: 'alice', roleId: 'cliprole' });
		expect((await (await call('create', { name: 'x' })).json()).error.code).toBe('TOO_MANY_CLIPS');
	});
});
test('Redis payload has null body and delete notification survives rejected PG delete while cancelling trailing update', async () => {
	await seed();
	await withHttp(async (call) => {
		expect((await call('update', { clipId: 'clip' })).status).toBe(200);
		expect((await call('update', { clipId: 'clip' })).status).toBe(200);
		await resources.dataSource.query('CREATE FUNCTION reject_clip_delete() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION \'delete rejected\'; END; $$ LANGUAGE plpgsql');
		await resources.dataSource.query('CREATE TRIGGER reject_clip_delete BEFORE DELETE ON clip FOR EACH ROW EXECUTE FUNCTION reject_clip_delete()');
		try {
			expect((await call('delete', { clipId: 'clip' })).status).toBe(500);
			await new Promise(resolve => setTimeout(resolve, 3200));
			expect(messages).toEqual([
				{ channel: 'clipStream:clip', message: { type: 'updated', body: null } },
				{ channel: 'clipStream:clip', message: { type: 'deleted', body: null } },
			]);
			expect(await resources.dataSource.getRepository(MiClip).existsBy({ id: 'clip' })).toBe(true);
		} finally {
			await resources.dataSource.query('DROP TRIGGER reject_clip_delete ON clip');
			await resources.dataSource.query('DROP FUNCTION reject_clip_delete()');
		}
	});
});
test('real timer emits one trailing notification three seconds after final update and drain releases timers', async () => {
	await seed();
	await withHttp(async (call) => {
		expect((await call('update', { clipId: 'clip' })).status).toBe(200);
		await receivedUpdates(1);
		await new Promise(resolve => setTimeout(resolve, 100));
		expect((await call('update', { clipId: 'clip' })).status).toBe(200);
		expect(messages.filter(row => row.message.type === 'updated')).toHaveLength(1);
		await new Promise(resolve => setTimeout(resolve, 3200));
		await receivedUpdates(2);
		expect((await call('update', { clipId: 'clip' })).status).toBe(200);
		expect((await call('update', { clipId: 'clip' })).status).toBe(200);
		await receivedUpdates(3);
	});
	const before = messages.length;
	await new Promise(resolve => setTimeout(resolve, 3100));
	expect(messages).toHaveLength(before);
});
test('new synchronized clip entities match historical migrations with no pending schema DDL', async () => {
	await assertMigrationsApplied(database.config.database);
	await assertSchemaMatches(database.config.database);
});
test('Redis failure preserves saved update/delete results, diagnoses each started publication and drains', async () => {
	await seed();
	const failed = vi.spyOn(resources.postingStream, 'clip').mockRejectedValue(Error('redis unavailable'));
	const error = vi.fn();
	const app = createBackendHttpApp({ ...resources, logger: { ...resources.logger, error } }, database.config);
	const call = (operation: string) => app.request(`/api/clips/${operation}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: 'alicetoken123456', clipId: 'clip', name: 'saved' }) });
	try {
		expect((await call('update')).status).toBe(200);
		expect((await resources.dataSource.getRepository(MiClip).findOneByOrFail({ id: 'clip' })).name).toBe('saved');
		expect((await call('delete')).status).toBe(204);
		await drainHttpAppWork(app);
		expect(await resources.dataSource.getRepository(MiClip).existsBy({ id: 'clip' })).toBe(false);
		expect(error.mock.calls.filter(([event]) => event === 'clip.publish-failed')).toHaveLength(2);
	} finally {
		failed.mockRestore();
		await drainHttpAppWork(app);
	}
});
