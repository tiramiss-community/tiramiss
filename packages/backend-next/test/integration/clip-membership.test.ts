/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { Redis } from 'ioredis';
import { MiAccessToken, MiClip, MiClipFavorite, MiClipNote, MiMeta, MiNote, MiRole, MiRoleAssignment, MiUser } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createTestLogger } from '../helpers/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import corpus from '../../../../docs/superpowers/compatibility/clip-membership/corpus.json' with { type: 'json' };
import observations from '../../../../docs/superpowers/compatibility/clip-membership/observations.json' with { type: 'json' };
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let subscriber: Redis;
const messages: unknown[] = [];
const diagnostics = vi.fn();
beforeAll(async () => {
	database = await createTestDatabase();
	database.config.redisForPubsub = { ...database.config.redisForPubsub, port: Number(process.env.BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT ?? 56380) };
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, { ...createTestLogger('membership-test', () => {}), error: diagnostics });
	const manager = resources.dataSource.manager;
	await manager.getRepository(MiUser).insert([
		{ id: 'alice', username: 'alice', usernameLower: 'alice', token: 'alicetoken123456' },
		{ id: 'bob', username: 'bob', usernameLower: 'bob', token: 'bobtoken12345678' },
	]);
	await manager.getRepository(MiMeta).insert({ id: 'singleton' });
	await manager.getRepository(MiAccessToken).insert([
		{ id: 'account', userId: 'alice', token: 'accounttoken12345', hash: 'accounttoken12345', permission: ['write:account'] },
		{ id: 'favorite', userId: 'alice', token: 'favoritetoken1234', hash: 'favoritetoken1234', permission: ['write:clip-favorite'] },
	]);
	await manager.getRepository(MiNote).insert([{ id: 'note', userId: 'alice', visibility: 'public' }, { id: 'hidden', userId: 'bob', visibility: 'specified', visibleUserIds: [] }]);
	subscriber = new Redis(database.config.redisForPubsub);
	subscriber.on('message', (_channel, payload) => {
		const value = JSON.parse(payload);
		if (value.channel.startsWith('clipStream:')) {
			messages.push(value);
		}
	});
	await subscriber.subscribe(new URL(database.config.url).host);
});
afterAll(async () => {
	await subscriber?.quit();
	await resources?.close();
	await database?.close();
});

async function seed(item = corpus.cases[0]) {
	const manager = resources.dataSource.manager;
	await manager.getRepository(MiClip).createQueryBuilder().delete().execute();
	await manager.getRepository(MiUser).update('alice', { isSuspended: false, movedToUri: null });
	await manager.getRepository(MiRole).createQueryBuilder().delete().execute();
	await manager.getRepository(MiClip).insert(corpus.rows.map(row => ({ ...row, name: row.id })));
	await manager.getRepository(MiNote).update({ id: 'note' }, { clippedCount: 'membership' in item ? 1 : 0 });
	await manager.getRepository(MiNote).update({ id: 'hidden' }, { clippedCount: 0 });
	await manager.getRepository(MiMeta).update('singleton', { policies: { noteEachClipsLimit: 'limit' in item ? item.limit : 5 } as never });
	if ('membership' in item) {
		await manager.getRepository(MiClipNote).insert({ id: 'existing', clipId: item.input.clipId, noteId: item.input.noteId! });
	}
	if ('favorite' in item) {
		await manager.getRepository(MiClipFavorite).insert({ id: 'existing', clipId: item.input.clipId, userId: 'alice' });
	}
	messages.length = 0;
	diagnostics.mockClear();
}

async function withHttp(run: (call: (operation: string, input?: object, token?: string | null) => Promise<Response>, idle: () => Promise<void>, url: string) => Promise<void>) {
	const app = createBackendHttpApp(resources, database.config);
	const server = await listenHttp(app, { port: 0 });
	const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	const call = (operation: string, input: object = {}, token: string | null = 'alicetoken123456') => fetch(`${url}/api/clips/${operation}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: token, ...input }) });
	try {
		await run(call, () => drainHttpAppWork(app), url);
	} finally {
		await closeHttp(server);
		await drainHttpAppWork(app);
	}
}

async function rejectWrite(table: string, operation: string, condition = 'TRUE') {
	await resources.dataSource.query(`CREATE FUNCTION reject_membership_write() RETURNS trigger AS $$ BEGIN IF ${condition} THEN RAISE EXCEPTION 'write rejected'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
	await resources.dataSource.query(`CREATE TRIGGER reject_membership_write BEFORE ${operation} ON ${table} FOR EACH ROW EXECUTE FUNCTION reject_membership_write()`);
	return async () => {
		await resources.dataSource.query(`DROP TRIGGER reject_membership_write ON ${table}`);
		await resources.dataSource.query('DROP FUNCTION reject_membership_write()');
	};
}

for (const item of corpus.cases) {
	test(`listening HTTP and PG match fixed source: ${item.id}`, async () => {
		await seed(item);
		const expected = observations.cases.find(value => value.id === item.id)!;
		const failure = 'fail' in item ? item.fail : undefined;
		const target = failure === 'insertMembership' ? ['clip_note', 'INSERT'] : failure === 'removeMembership' ? ['clip_note', 'DELETE'] : failure === 'insertFavorite' ? ['clip_favorite', 'INSERT'] : failure === 'removeFavorite' ? ['clip_favorite', 'DELETE'] : failure === 'touch' ? ['clip', 'UPDATE'] : failure === 'increment' || failure === 'decrement' ? ['note', 'UPDATE'] : null;
		const cleanup = target ? await rejectWrite(target[0], target[1]) : undefined;
		try {
			await withHttp(async (call, idle) => {
				const response = await call(item.operation, item.input);
				const body = response.status === 204 ? undefined : await response.json();
				const error = 'error' in expected ? expected.error : undefined;
				expect(response.status, JSON.stringify(body)).toBe(error ? 'message' in error ? 500 : 400 : 204);
				if (error && 'code' in error) {
					expect(body.error).toMatchObject(error);
				}
				await idle();
				const members = await resources.dataSource.getRepository(MiClipNote).find();
				const favorites = await resources.dataSource.getRepository(MiClipFavorite).find();
				const normalize = (rows: object[]) => rows.map(row => ({ ...row, id: (row as { id: string }).id === 'existing' ? 'existing' : 'generated' }));
				expect(normalize(members.map(({ id, clipId, noteId }) => ({ id, clipId, noteId })))).toEqual(expected.memberships);
				expect(normalize(favorites.map(({ id, clipId, userId }) => ({ id, clipId, userId })))).toEqual(expected.favorites);
				const clip = await resources.dataSource.getRepository(MiClip).findOneByOrFail({ id: 'own' });
				expect(clip.lastClippedAt !== null).toBe(expected.lastClippedAt !== null);
				const noteId = item.input.noteId === 'hidden' ? 'hidden' : 'note';
				expect((await resources.dataSource.getRepository(MiNote).findOneByOrFail({ id: noteId })).clippedCount).toBe(expected.clippedCount);
				if (expected.events.length) {
					await vi.waitFor(() => expect(messages).toHaveLength(1));
				}
				expect(messages).toEqual(expected.events.map(id => ({ channel: `clipStream:${id}`, message: { type: 'updated', body: null } })));
				if (failure === 'touch' || failure === 'increment' || failure === 'decrement') {
					expect(diagnostics.mock.calls.some(([event]) => event === (failure === 'touch' ? 'clip.last-clipped-failed' : 'clip.count-failed'))).toBe(true);
				}
			});
		} finally {
			await cleanup?.();
		}
	});
}
test('scope, credential, suspended and moved gates apply to each operation', async () => {
	await seed();
	await withHttp(async (call, _idle, url) => {
		for (const operation of ['add-note', 'remove-note', 'favorite', 'unfavorite']) {
			const input = { clipId: 'own', noteId: 'note' };
			expect((await fetch(`${url}/api/clips/${operation}`)).status).toBe(405);
			expect((await (await call(operation, input, null)).json()).error.code).toBe('CREDENTIAL_REQUIRED');
			const wrongScope = operation.includes('favorite') ? 'accounttoken12345' : 'favoritetoken1234';
			expect((await (await call(operation, input, wrongScope)).json()).error.code).toBe('PERMISSION_DENIED');
			await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: true });
			expect((await (await call(operation, input)).json()).error.code).toBe('YOUR_ACCOUNT_SUSPENDED');
			await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false, movedToUri: 'https://moved.test/user' });
			expect((await (await call(operation, input)).json()).error.code).toBe('YOUR_ACCOUNT_MOVED');
			await resources.dataSource.getRepository(MiUser).update('alice', { movedToUri: null });
		}
	});
});
test('assigned role limit, repeated operations and hidden-to-private unfavorite persist through next HTTP request', async () => {
	await seed();
	const manager = resources.dataSource.manager;
	await manager.getRepository(MiRole).insert({ id: 'role', name: 'role', description: '', updatedAt: new Date(), lastUsedAt: new Date(), policies: { noteEachClipsLimit: { useDefault: false, priority: 1, value: 0 } } as never });
	await manager.getRepository(MiRoleAssignment).insert({ id: 'assignment', userId: 'alice', roleId: 'role' });
	await withHttp(async call => {
		expect((await (await call('add-note', { clipId: 'own', noteId: 'note' })).json()).error.code).toBe('TOO_MANY_CLIP_NOTES');
		expect((await call('favorite', { clipId: 'public' }, 'favoritetoken1234')).status).toBe(204);
		expect((await (await call('favorite', { clipId: 'public' })).json()).error.code).toBe('ALREADY_FAVORITED');
		await manager.getRepository(MiClip).update('public', { isPublic: false });
		expect((await call('unfavorite', { clipId: 'public' }, 'favoritetoken1234')).status).toBe(204);
		expect((await (await call('unfavorite', { clipId: 'public' })).json()).error.code).toBe('NOT_FAVORITED');
	});
});
test('HTTP succeeds while auxiliary writes remain blocked, and drain waits for started writes', async () => {
	await seed();
	const runner = resources.dataSource.createQueryRunner();
	await runner.connect();
	await runner.startTransaction();
	await runner.manager.getRepository(MiClip).createQueryBuilder('clip').setLock('for_no_key_update').where('clip.id = :id', { id: 'own' }).getOne();
	try {
		await withHttp(async (call, idle) => {
			try {
				expect((await call('add-note', { clipId: 'own', noteId: 'note' })).status).toBe(204);
				expect(await resources.dataSource.getRepository(MiClipNote).countBy({ clipId: 'own' })).toBe(1);
				expect((await resources.dataSource.getRepository(MiClip).findOneByOrFail({ id: 'own' })).lastClippedAt).toBeNull();
				let done = false;
				const draining = idle().then(() => {
					done = true;
				});
				await new Promise(resolve => setTimeout(resolve, 50));
				expect(done).toBe(false);
				await runner.commitTransaction();
				await draining;
				expect((await resources.dataSource.getRepository(MiClip).findOneByOrFail({ id: 'own' })).lastClippedAt).not.toBeNull();
			} finally {
				if (runner.isTransactionActive) {
					await runner.rollbackTransaction();
				}
			}
		});
	} finally {
		if (runner.isTransactionActive) {
			await runner.rollbackTransaction();
		}
		await runner.release();
	}
});
test('add-note consumes production Redis quota including failed calls, before input validation', async () => {
	await seed();
	vi.stubEnv('NODE_ENV', 'production');
	try {
		await withHttp(async call => {
			for (let attempt = 0; attempt < 20; attempt++) {
				const response = await call('add-note', { clipId: 'own', noteId: 'note' }, 'accounttoken12345');
				expect(response.status).toBe(attempt === 0 ? 204 : 400);
			}
			const response = await call('add-note', {}, 'favoritetoken1234');
			expect(response.status).toBe(429);
			expect((await response.json()).error.code).toBe('RATE_LIMIT_EXCEEDED');
			await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: true, movedToUri: 'https://moved.test/user' });
			expect((await call('add-note', {})).status).toBe(429);
			for (let attempt = 0; attempt < 20; attempt++) {
				expect((await call('add-note', {}, null)).status).toBe(401);
			}
			expect((await call('add-note', {}, null)).status).toBe(429);
		});
	} finally {
		vi.unstubAllEnvs();
	}
});
test('add/remove and management update share the same leading/trailing timer; failed Redis preserves membership', async () => {
	await seed();
	await withHttp(async call => {
		expect((await call('update', { clipId: 'own', name: 'same-timer' })).status).toBe(200);
		expect((await call('add-note', { clipId: 'own', noteId: 'note' })).status).toBe(204);
		expect((await call('remove-note', { clipId: 'own', noteId: 'note' })).status).toBe(204);
		await vi.waitFor(() => expect(messages).toHaveLength(1));
		await vi.waitFor(() => expect(messages).toHaveLength(2), { timeout: 4000 });
	});
	await seed();
	const rejected = vi.spyOn(resources.postingStream, 'clip').mockRejectedValue(Error('redis unavailable'));
	try {
		await withHttp(async (call, idle) => {
			expect((await call('add-note', { clipId: 'own', noteId: 'note' })).status).toBe(204);
			await idle();
			expect(await resources.dataSource.getRepository(MiClipNote).countBy({ clipId: 'own' })).toBe(1);
			expect(diagnostics.mock.calls.some(([event]) => event === 'clip.publish-failed')).toBe(true);
		});
	} finally {
		rejected.mockRestore();
	}
});
