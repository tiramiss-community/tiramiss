/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { MiAccessToken, MiMuting, MiRenoteMuting, MiUser, MiUserProfile, MiFollowing } from 'backend-upstream/entities';
import { In } from 'typeorm';
import { WebSocket } from 'ws';
import { Redis } from 'ioredis';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createStreamingReader } from '../../src/platform/database/streaming.js';
import { createNoteNotificationReader } from '../../src/platform/database/note-notifications.js';
import { createUserMuteStore } from '../../src/platform/database/user-mute.js';
import { userMuteService } from '../helpers/user-mute-source.js';
import { createTestDatabase } from '../helpers/database.js';
import { openPostingWebSocket } from '../../src/composition/posting-websocket.js';
import { createPostingStream } from '../../src/platform/posting-stream.js';
import { openUserMuting, createUserMuteRuntime, createUserMuteHttp } from '../../src/composition/user-mute.js';
import { createUserMuteCache } from '../../src/platform/user-mute-cache.js';
import type { Server } from 'node:http';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let server: Server;
let websocket: Awaited<ReturnType<typeof openPostingWebSocket>>;
let url: string;
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(
		database.config,
		createLogger('user-mute-test', () => {}),
	);
	await resources.dataSource
		.getRepository(MiUser)
		.insert(['alice', 'bob', 'carol'].map((id) => ({ id, username: id, usernameLower: id, token: `${id}token123456`.padEnd(16, 'x') })));
	await resources.dataSource.getRepository(MiUserProfile).insert(['alice', 'bob', 'carol'].map((userId) => ({ userId })));
	await resources.dataSource.getRepository(MiAccessToken).insert([
		{ id: 'mutescope', userId: 'alice', token: 'mutes-write-access-token', hash: 'mutes-write-access-token', permission: ['write:mutes'] },
		{ id: 'denied', userId: 'alice', token: 'accountreadaccess', hash: 'accountreadaccess', permission: ['read:account'] },
	]);
	server = await listenHttp(createBackendHttpApp(resources, database.config), { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	websocket = await openPostingWebSocket(server, resources, database.config, (error) => {
		throw error;
	});
});
afterAll(async () => {
	await websocket?.close();
	if (server) {
		await closeHttp(server);
	}
	await resources?.close();
	await database?.close();
});
beforeEach(async () => {
	await resources.userMuting.idle();
	await resources.dataSource.getRepository(MiMuting).clear();
	await resources.dataSource.getRepository(MiRenoteMuting).clear();
	await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false, movedToUri: null });
	await Promise.all([resources.userMuting.muted.delete('alice'), resources.userMuting.renoteMuted.delete('alice')]);
});

function request(kind: string, operation: string, input: object, token: string | null = 'alicetoken123456') {
	return fetch(`${url}/api/${kind}/${operation}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ i: token, ...input }),
	});
}

for (const kind of ['mute', 'renote-mute'] as const) {
	test(`${kind} authenticated HTTP writes refresh actual Redis/memory cache and stream facts`, async () => {
		const cache = kind === 'mute' ? resources.userMuting.muted : resources.userMuting.renoteMuted;
		const repository = resources.dataSource.getRepository(kind === 'mute' ? MiMuting : MiRenoteMuting);
		expect([...(await cache.fetch('alice'))]).toEqual([]);
		const created = await request(kind, 'create', { userId: 'bob' }, 'mutes-write-access-token');
		expect(created.status, await created.text()).toBe(204);
		await resources.userMuting.idle();
		expect(await repository.findOneBy({ muterId: 'alice', muteeId: 'bob' })).not.toBeNull();
		expect([...(await cache.fetch('alice'))]).toEqual(['bob']);
		const key = `kvcache:${kind === 'mute' ? 'userMutings' : 'renoteMutings'}:alice`;
		expect(await resources.redis.get(key)).toBe('["bob"]');
		expect(await resources.redis.ttl(key)).toBeGreaterThan(1790);
		const reader = createStreamingReader(
			resources.dataSource.manager,
			resources.redis,
			resources.logger,
			{ url: database.config.url, createdAtFromId: () => 0 },
			resources.actorEmojis,
			resources.channelMuting.cache,
			resources.userMuting,
		);
		expect((await reader.readFacts('alice'))[kind === 'mute' ? 'mutedUsers' : 'renoteMutedUsers'].has('bob')).toBe(true);
		if (kind === 'mute') {
			expect((await createNoteNotificationReader(resources.dataSource.manager).readReception('alice', 'bob', 'mention')).muted).toBe(true);
		}
		expect((await (await request(kind, 'create', { userId: 'bob' })).json()).error.code).toBe('ALREADY_MUTING');
		expect((await request(kind, 'delete', { userId: 'bob' })).status).toBe(204);
		await resources.userMuting.idle();
		expect(await repository.count()).toBe(0);
		expect((await reader.readFacts('alice'))[kind === 'mute' ? 'mutedUsers' : 'renoteMutedUsers'].has('bob')).toBe(false);
		expect((await (await request(kind, 'delete', { userId: 'bob' })).json()).error.code).toBe('NOT_MUTING');
	});
}
test('HTTP preserves self/unknown, credentials, scope, suspension and create-only moved prohibition', async () => {
	for (const kind of ['mute', 'renote-mute']) {
		for (const operation of ['create', 'delete']) {
			for (const [token, code] of [
				[null, 'CREDENTIAL_REQUIRED'],
				['badtoken', 'AUTHENTICATION_FAILED'],
				['accountreadaccess', 'PERMISSION_DENIED'],
			] as const) {
				expect((await (await request(kind, operation, {}, token)).json()).error.code).toBe(code);
			}
			expect((await (await request(kind, operation, { userId: 'alice' })).json()).error.code).toBe('MUTEE_IS_YOURSELF');
			expect((await (await request(kind, operation, { userId: 'missing' })).json()).error.code).toBe('NO_SUCH_USER');
		}
		await resources.dataSource.getRepository(MiUser).update('alice', { movedToUri: 'https://moved.test' });
		const moved = await request(kind, 'create', {});
		expect(moved.status).toBe(403);
		expect((await moved.json()).error).toMatchObject({ code: 'YOUR_ACCOUNT_MOVED', kind: 'permission' });
		expect((await (await request(kind, 'delete', {})).json()).error.code).toBe('INVALID_PARAM');
		await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: true });
		expect((await (await request(kind, 'create', {})).json()).error.code).toBe('YOUR_ACCOUNT_SUSPENDED');
		await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false, movedToUri: null });
	}
});
test('normal mute expiresAt past/equal is a no-op, zero/null indefinite; expired storage remains active until erase', async () => {
	for (const expiresAt of [-1, Date.now()]) {
		expect((await request('mute', 'create', { userId: 'bob', expiresAt })).status).toBe(204);
		expect(await resources.dataSource.getRepository(MiMuting).count()).toBe(0);
	}
	for (const expiresAt of [0, null]) {
		expect((await request('mute', 'create', { userId: 'bob', expiresAt })).status).toBe(204);
		expect(await resources.dataSource.getRepository(MiMuting).findOneByOrFail({ muteeId: 'bob' })).toMatchObject({ expiresAt: null });
		expect((await request('mute', 'delete', { userId: 'bob' })).status).toBe(204);
	}
	await resources.userMuting.idle();
	await resources.dataSource.getRepository(MiMuting).insert([
		{ id: 'past', muterId: 'alice', muteeId: 'bob', expiresAt: new Date(1) },
		{ id: 'equal', muterId: 'alice', muteeId: 'carol', expiresAt: new Date(2) },
	]);
	await resources.userMuting.muted.refresh('alice');
	expect([...(await resources.userMuting.muted.fetch('alice'))].sort()).toEqual(['bob', 'carol']);
	await resources.userMuting.eraseExpired(2);
	await resources.userMuting.idle();
	expect((await resources.dataSource.getRepository(MiMuting).find()).map((row) => row.id)).toEqual(['equal']);
	expect([...(await resources.userMuting.muted.fetch('alice'))]).toEqual(['carol']);
});
test('literal upstream service and new adapter save/delete the same rows with actual PostgreSQL', async () => {
	for (const kind of ['mute', 'renote-mute'] as const) {
		const rows = resources.dataSource.getRepository(kind === 'mute' ? MiMuting : MiRenoteMuting);
		const cache = kind === 'mute' ? resources.userMuting.muted : resources.userMuting.renoteMuted;
		const upstream = userMuteService(
			kind === 'mute' ? 'UserMutingService' : 'UserRenoteMutingService',
			{
				[kind === 'mute' ? 'mutingsRepository' : 'renoteMutingsRepository']: rows,
				idService: { gen: () => 'literal' },
				cacheService: { [kind === 'mute' ? 'userMutingsCache' : 'renoteMutingsCache']: cache },
			},
			{ In },
		);
		await upstream.mute({ id: 'alice' }, { id: 'bob' }, new Date(123456));
		await expect.poll(async () => (await cache.fetch('alice')).has('bob')).toBe(true);
		const source = await rows.findOneByOrFail({ id: 'literal' });
		await upstream.unmute([source]);
		await expect.poll(async () => (await cache.fetch('alice')).has('bob')).toBe(false);
		const store = createUserMuteStore(resources.dataSource.manager);
		await store.insert(kind, { id: 'new', muterId: 'alice', muteeId: 'bob', expiresAt: new Date(123456) });
		expect(await rows.findOneByOrFail({ id: 'new' })).toEqual({ ...source, id: 'new' });
		await store.remove(kind, [{ id: 'new', muterId: 'alice', muteeId: 'bob' }]);
		expect(await rows.count()).toBe(0);
	}
});
test('storage failure leaves rows/cache unchanged and a later request can retry normally', async () => {
	await resources.userMuting.muted.fetch('alice');
	await resources.dataSource.query('ALTER TABLE muting RENAME TO muting_unavailable');
	try {
		expect((await request('mute', 'create', { userId: 'bob' })).status).toBe(500);
	} finally {
		await resources.dataSource.query('ALTER TABLE muting_unavailable RENAME TO muting');
	}
	expect(await resources.dataSource.getRepository(MiMuting).count()).toBe(0);
	expect([...(await resources.userMuting.muted.fetch('alice'))]).toEqual([]);
	expect((await request('mute', 'create', { userId: 'bob' })).status).toBe(204);
});

test('normal WebSocket uses warm user/renote cache even when database rows are independently removed', async () => {
	await resources.dataSource.getRepository(MiFollowing).insert({ id: 'alicebob', followerId: 'alice', followeeId: 'bob' });
	const publisher = createPostingStream(resources.redis, database.config.url);

	async function observe(kind: 'mute' | 'renote-mute', hidden: boolean) {
		const socket = new WebSocket(`${url.replace('http:', 'ws:')}/streaming?i=alicetoken123456`);
		const messages: Array<{ type: string; body?: { type?: string; body?: { id: string } } }> = [];
		socket.on('message', (value) => messages.push(JSON.parse(value.toString())));
		try {
			await new Promise<void>((resolve, reject) => {
				socket.once('open', resolve);
				socket.once('error', reject);
			});
			socket.send(JSON.stringify({ type: 'connect', body: { channel: 'homeTimeline', id: 'home', pong: true } }));
			socket.send(JSON.stringify({ type: 'connect', body: { channel: 'main', id: 'main', pong: true } }));
			await expect.poll(() => messages.filter((message) => message.type === 'connected').length).toBe(2);
			const note = {
				id: `${kind}-${hidden}`,
				createdAt: new Date().toISOString(),
				userId: 'bob',
				user: { id: 'bob', host: null },
				visibility: 'public',
				text: kind === 'mute' ? 'hello' : null,
				cw: null,
				fileIds: [],
				reactions: {},
				...(kind === 'renote-mute'
					? {
							renoteId: 'original',
							renote: {
								id: 'original',
								createdAt: new Date().toISOString(),
								userId: 'carol',
								user: { id: 'carol', host: null },
								visibility: 'public',
								text: 'original',
								cw: null,
								fileIds: [],
								reactions: {},
							},
						}
					: {}),
			};
			await publisher.notes(note);
			await publisher.main('alice', 'reply', { id: 'barrier' });
			await expect.poll(() => messages.some((message) => message.body?.body?.id === 'barrier')).toBe(true);
			expect(messages.some((message) => message.body?.body?.id === note.id)).toBe(!hidden);
		} finally {
			socket.terminate();
		}
	}

	for (const kind of ['mute', 'renote-mute'] as const) {
		expect((await request(kind, 'create', { userId: 'bob' })).status).toBe(204);
		await resources.userMuting.idle();
		await resources.dataSource.getRepository(kind === 'mute' ? MiMuting : MiRenoteMuting).clear();
		await observe(kind, true);
		await (kind === 'mute' ? resources.userMuting.muted : resources.userMuting.renoteMuted).refresh('alice');
		await observe(kind, false);
	}
});
test('real Redis refresh failure preserves writes; normal succeeds with diagnostics and renote returns an error', async () => {
	const redis = new Redis({ ...database.config.redis, lazyConnect: true, retryStrategy: () => null, enableOfflineQueue: false });
	await redis.connect();
	const store = createUserMuteStore(resources.dataSource.manager);
	const errors: unknown[] = [];
	const muted = createUserMuteCache({ redis, namespace: 'userMutings', read: (userId) => store.read('mute', userId) });
	const renoteMuted = createUserMuteCache({ redis, namespace: 'renoteMutings', read: (userId) => store.read('renote-mute', userId) });
	const runtime = createUserMuteRuntime({
		store,
		muted,
		renoteMuted,
		limit: async () => {},
		newId: () => 'failure-row',
		onError: (error) => errors.push(error),
	});
	const app = createUserMuteHttp({ ...resources, userMuting: { ...runtime, limitGuest: async () => {} } });
	redis.disconnect();
	try {
		for (const kind of ['mute', 'renote-mute'] as const) {
			const response = await app.request(`/api/${kind}/create`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ i: 'alicetoken123456', userId: 'bob' }),
			});
			expect(response.status).toBe(kind === 'mute' ? 204 : 500);
			await runtime.idle();
			expect(await resources.dataSource.getRepository(kind === 'mute' ? MiMuting : MiRenoteMuting).count()).toBe(1);
			expect([...(await (kind === 'mute' ? muted : renoteMuted).fetch('alice'))]).toEqual(['bob']);
		}
		expect(errors).toHaveLength(1);
	} finally {
		await runtime.close();
	}
});

test('production create quotas use distinct source keys and delete does not consume a create quota', async () => {
	const environment = process.env.NODE_ENV;
	process.env.NODE_ENV = 'production';
	let runtime: ReturnType<typeof openUserMuting>;
	try {
		runtime = openUserMuting(resources, database.config);
	} finally {
		process.env.NODE_ENV = environment;
	}
	const app = createUserMuteHttp({ ...resources, userMuting: runtime });
	try {
		for (let index = 0; index < 21; index++) {
			const response = await app.request('/api/mute/create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: 'alicetoken123456', userId: 'bob', expiresAt: 1 }) });
			expect(response.status).toBe(index < 20 ? 204 : 429);
			if (index === 20) {
				expect((await response.json()).error).toMatchObject({ code: 'RATE_LIMIT_EXCEEDED', id: 'd5826d14-3982-4d2e-8011-b9e9f02499ef' });
			}
		}
		const create = await app.request('/api/renote-mute/create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: 'alicetoken123456', userId: 'bob' }) });
		expect(create.status).toBe(204);
		const remove = await app.request('/api/renote-mute/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: 'alicetoken123456', userId: 'bob' }) });
		expect(remove.status).toBe(204);
		for (let index = 0; index < 20; index++) {
			await runtime.limitGuest('renote-mute', '192.0.2.1');
		}
		await expect(runtime.limitGuest('renote-mute', '192.0.2.1')).rejects.toMatchObject({ code: 'RATE_LIMIT_EXCEEDED' });
	} finally {
		await runtime.close();
	}
});
