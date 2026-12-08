/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { MiChannel, MiChannelMuting, MiUser, MiUserProfile, MiChannelFollowing, MiAccessToken } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import type { Server } from 'node:http';
import { createPinnedChannelCache, createPinnedChannelMuteService } from '../helpers/channel-mute-source.js';
import { createChannelMuteCache } from '../../src/platform/channel-mute-cache.js';
import { WebSocket } from 'ws';
import { In } from 'typeorm';
import { Redis } from 'ioredis';
import { createChannelMuteRuntime, createChannelMuteHttp } from '../../src/composition/channel-mute.js';
import { createChannelMuteStore } from '../../src/platform/database/channel-mute.js';
import { openPostingWebSocket } from '../../src/composition/posting-websocket.js';
import { createPostingStream } from '../../src/platform/posting-stream.js';
import { createTestDatabase } from '../helpers/database.js';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let server: Server;
let url: string;
let websocketServer: Awaited<ReturnType<typeof openPostingWebSocket>>;
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('channel-mute-test', () => { }));
	await resources.dataSource.getRepository(MiUser).insert({ id: 'alice', username: 'alice', usernameLower: 'alice', token: 'alicetoken123456' });
	await resources.dataSource.getRepository(MiChannel).insert({ id: 'channel', userId: 'alice', name: 'channel' });
	await resources.dataSource.getRepository(MiAccessToken).insert([{ id: 'scoped', userId: 'alice', token: 'channelswriteaccess', hash: 'channelswriteaccess', permission: ['write:channels'] }, { id: 'denied', userId: 'alice', token: 'accountreadaccess', hash: 'accountreadaccess', permission: ['read:account'] }]);
	await resources.dataSource.getRepository(MiUserProfile).insert({ userId: 'alice' });
	await resources.dataSource.getRepository(MiChannelFollowing).insert({ id: 'following', followerId: 'alice', followeeId: 'channel' });
	server = await listenHttp(createBackendHttpApp(resources, database.config), { port: 0 });
	url = `http://127.0.0.1:${(server.address() as {
		port: number;
	}).port}`;
	websocketServer = await openPostingWebSocket(server, resources, database.config, error => {
		throw error;
	});
});
afterAll(async () => {
	await websocketServer?.close();
	if (server) {
		await closeHttp(server);
	}
	await resources?.close();
	await database?.close();
});
beforeEach(async () => {
	await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false, movedToUri: null });
	await resources.channelMuting.idle();
	await resources.dataSource.getRepository(MiChannelMuting).clear();
	await resources.channelMuting.cache.delete('alice');
});

function request(operation: string, input: object, token: string | null = 'alicetoken123456') {
	return fetch(`${url}/api/channels/mute/${operation}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: token, ...input }) });
}

test('create stores an indefinite channel mute and delete removes it', async () => {
	const response = await request('create', { channelId: 'channel' });
	expect(response.status, await response.text()).toBe(204);
	expect(await resources.dataSource.getRepository(MiChannelMuting).findOneBy({ userId: 'alice', channelId: 'channel' })).toMatchObject({ expiresAt: null });
	await expect.poll(async () => (await resources.channelMuting.cache.get('alice'))?.has('channel')).toBe(true);
	expect((await request('delete', { channelId: 'channel' })).status).toBe(204);
	expect(await resources.dataSource.getRepository(MiChannelMuting).count()).toBe(0);
	await expect.poll(() => resources.redis.get('kvcache:channelMutingChannels:alice')).toBeNull();
});
test('credentials, suspension and moved checks precede input and leave storage unchanged', async () => {
	await resources.dataSource.getRepository(MiChannelMuting).clear();
	for (const [token, code] of [[null, 'CREDENTIAL_REQUIRED'], ['invalidtoken', 'AUTHENTICATION_FAILED'], ['accountreadaccess', 'PERMISSION_DENIED']] as const) {
		expect((await (await request('create', {}, token)).json()).error.code).toBe(code);
	}
	await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: true, movedToUri: 'https://other.test/users/alice' });
	expect((await (await request('create', {})).json()).error.code).toBe('YOUR_ACCOUNT_SUSPENDED');
	await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false });
	for (const operation of ['create', 'delete']) {
		const moved = await request(operation, {});
		expect(moved.status).toBe(403);
		expect(moved.headers.get('www-authenticate')).toBeNull();
		expect((await moved.json()).error).toMatchObject({ code: 'YOUR_ACCOUNT_MOVED', kind: 'permission' });
	}
	await resources.dataSource.getRepository(MiUser).update('alice', { movedToUri: null });
	expect((await (await request('create', {})).json()).error.code).toBe('INVALID_PARAM');
	expect(await resources.dataSource.getRepository(MiChannelMuting).count()).toBe(0);
});
test('create refreshes shared cache and delete invalidates it; duplicate precedes past expiry', async () => {
	await resources.channelMuting.cache.delete('alice');
	expect((await request('create', { channelId: 'channel', expiresAt: 0 })).status).toBe(204);
	await expect.poll(async () => (await resources.channelMuting.cache.get('alice'))?.has('channel')).toBe(true);
	const key = 'kvcache:channelMutingChannels:alice';
	await expect.poll(() => resources.redis.get(key)).toBe('["channel"]');
	expect(await resources.redis.ttl(key)).toBeGreaterThan(1790);
	expect((await (await request('create', { channelId: 'channel', expiresAt: 1 })).json()).error.code).toBe('ALREADY_MUTING_CHANNEL');
	expect((await request('delete', { channelId: 'channel' })).status).toBe(204);
	await expect.poll(async () => resources.redis.get(key)).toBeNull();
	expect((await (await request('delete', { channelId: 'channel' })).json()).error.code).toBe('NOT_MUTING_CHANNEL');
	expect((await (await request('create', { channelId: 'missing', expiresAt: 1 })).json()).error.code).toBe('NO_SUCH_CHANNEL');
	expect((await (await request('create', { channelId: 'channel', expiresAt: 1 })).json()).error.code).toBe('EXPIRES_AT_IS_PAST');
});
test('cold-cache API checks preserve pinned source persisted-mute behavior', async () => {
	const rows = resources.dataSource.getRepository(MiChannelMuting);
	await rows.insert({ id: 'cold', userId: 'alice', channelId: 'channel', expiresAt: new Date(1) });
	await resources.channelMuting.cache.delete('alice');
	expect((await (await request('delete', { channelId: 'channel' })).json()).error.code).toBe('NOT_MUTING_CHANNEL');
	expect((await request('create', { channelId: 'channel' })).status).toBe(204);
	expect(await rows.count()).toBe(2);
	await expect.poll(async () => (await resources.channelMuting.cache.get('alice'))?.has('channel')).toBe(true);
	await resources.channelMuting.cache.fetch('alice');
	expect((await request('delete', { channelId: 'channel' })).status).toBe(204);
	await expect.poll(() => resources.redis.get('kvcache:channelMutingChannels:alice')).toBeNull();
});
test('expiry removes strictly older rows, refreshes affected cache and reruns safely', async () => {
	const rows = resources.dataSource.getRepository(MiChannelMuting);
	const now = 1700000000000;
	await resources.dataSource.getRepository(MiChannel).insert(['equal', 'future', 'forever'].map(id => ({ id, userId: 'alice', name: id })));
	await rows.insert([
		{ id: 'past', userId: 'alice', channelId: 'channel', expiresAt: new Date(now - 1) },
		{ id: 'equal', userId: 'alice', channelId: 'equal', expiresAt: new Date(now) },
		{ id: 'future', userId: 'alice', channelId: 'future', expiresAt: new Date(now + 1) },
		{ id: 'forever', userId: 'alice', channelId: 'forever', expiresAt: null },
	]);
	const initial = await rows.find();
	expect([...(await resources.channelMuting.cache.fetch('alice'))].sort()).toEqual(['channel', 'equal', 'forever', 'future']);
	await resources.channelMuting.eraseExpired(now);
	await resources.channelMuting.idle();
	expect((await rows.find()).map(row => row.id).sort()).toEqual(['equal', 'forever', 'future']);
	expect([...(await resources.channelMuting.cache.fetch('alice'))].sort()).toEqual(['equal', 'forever', 'future']);
	await resources.channelMuting.eraseExpired(now);
	await resources.channelMuting.idle();
	expect(await rows.count()).toBe(3);
	const forkRows = (await rows.find()).map(row => row.id).sort();
	await rows.clear();
	await rows.insert(initial);
	let refreshed = 0;
	const pinned = createPinnedChannelCache(resources.redis, createChannelMuteStore(resources.dataSource.manager).read, () => now);
	try {
		const service = createPinnedChannelMuteService(rows, { refresh: async (id: string) => {
			await pinned.refresh(id);
			refreshed++;
		} }, now, { In });
		await service.eraseExpiredMutings();
		await expect.poll(() => refreshed).toBe(1);
		expect((await rows.find()).map(row => row.id).sort()).toEqual(forkRows);
		expect([...(await pinned.get('alice'))!].sort()).toEqual(['equal', 'forever', 'future']);
	} finally {
		pinned.dispose();
	}
});
test('DB failure prevents erase; preserved rows can be removed by later execution', async () => {
	await resources.dataSource.getRepository(MiChannelMuting).insert({ id: 'failure', userId: 'alice', channelId: 'channel', expiresAt: new Date(1) });
	await resources.dataSource.query('ALTER TABLE channel_muting RENAME TO channel_muting_unavailable');
	try {
		expect((await request('create', { channelId: 'channel' })).status).toBe(500);
		await expect(resources.channelMuting.eraseExpired(1700000000002)).rejects.toThrow();
	} finally {
		await resources.dataSource.query('ALTER TABLE channel_muting_unavailable RENAME TO channel_muting');
	}
	expect(await resources.dataSource.getRepository(MiChannelMuting).count()).toBe(1);
	await resources.channelMuting.eraseExpired(1700000000002);
	await resources.channelMuting.idle();
	expect(await resources.dataSource.getRepository(MiChannelMuting).count()).toBe(0);
});
test('real Redis cold, warm, TTL and refresh behavior agree with literal upstream cache classes', async () => {
	let clock = 1700000000000;
	let stored = new Set(['channel']);
	let handler: ((event: {
		type: string;
		body: Record<string, unknown>;
	}) => void) | undefined;
	const fork = createChannelMuteCache({ redis: resources.redis,
		events: { register(value) {
			handler = value.onInternal;
			return () => {
				handler = undefined;
			};
		} },
		read: async () => new Set(stored), now: () => clock, onError: () => { },
	});
	const pinned = createPinnedChannelCache(resources.redis, async () => new Set(stored), () => clock);

	async function observe(cache: typeof pinned | typeof fork) {
		await cache.delete('cacheuser');
		const cold = await cache.get('cacheuser');
		const fetched = [...await cache.fetch('cacheuser')];
		const ttl = await resources.redis.ttl('kvcache:channelMutingChannels:cacheuser');
		expect(ttl).toBeGreaterThan(1790);
		expect(ttl).toBeLessThanOrEqual(1800);
		stored = new Set(['other']);
		await resources.redis.set('kvcache:channelMutingChannels:cacheuser', '["redisother"]');
		clock += 60000;
		const equal = [...(await cache.get('cacheuser'))!];
		clock++;
		const redis = [...(await cache.get('cacheuser'))!];
		await cache.refresh('cacheuser');
		const refreshed = [...(await cache.get('cacheuser'))!];
		await cache.delete('cacheuser');
		return { cold, fetched, equal, redis, refreshed, deleted: await cache.get('cacheuser') };
	}

	try {
		const source = await observe(pinned);
		stored = new Set(['channel']);
		clock = 1700000000000;
		expect(await observe(fork)).toEqual(source);
		expect(source).toEqual({ cold: undefined, fetched: ['channel'], equal: ['channel'], redis: ['redisother'], refreshed: ['other'], deleted: undefined });
		stored = new Set(['channel']);
		handler?.({ type: 'muteChannel', body: { userId: 'cacheuser' } });
		await expect.poll(async () => [...(await fork.get('cacheuser') ?? [])]).toEqual(['channel']);
		handler?.({ type: 'unmuteChannel', body: { userId: 'cacheuser' } });
		await expect.poll(() => fork.get('cacheuser')).toBeUndefined();
	} finally {
		pinned.dispose();
		await fork.close();
	}
	await expect(fork.fetch('cacheuser')).rejects.toThrow('closed');
});
test('public mute and unmute operations control channel notes through the normal websocket cache consumer', async () => {
	const publisher = createPostingStream(resources.redis, database.config.url);

	async function observe(muted: boolean) {
		const socket = new WebSocket(`${url.replace('http:', 'ws:')}/streaming?i=alicetoken123456`);
		const messages: Array<{
			type: string;
			body: {
				id?: string;
				type?: string;
				body?: {
					id: string;
				};
			};
		}> = [];
		socket.on('message', message => {
			messages.push(JSON.parse(message.toString()));
		});
		try {
			await new Promise<void>((resolve, reject) => {
				socket.once('open', resolve);
				socket.once('error', reject);
			});
			socket.send(JSON.stringify({ type: 'connect', body: { channel: 'homeTimeline', id: 'home', pong: true } }));
			socket.send(JSON.stringify({ type: 'connect', body: { channel: 'main', id: 'main', pong: true } }));
			await expect.poll(() => messages.filter(message => message.type === 'connected').length).toBe(2);
			const id = muted ? 'muted-channel-note' : 'visible-channel-note';
			await publisher.notes({ id, createdAt: new Date().toISOString(), userId: 'alice', user: { id: 'alice', host: null }, channelId: 'channel', visibility: 'public', text: 'channel note', cw: null, fileIds: [], reactions: {} });
			await publisher.main('alice', 'reply', { id: 'barrier' });
			await expect.poll(() => messages.some(message => message.body?.body?.id === 'barrier')).toBe(true);
			expect(messages.some(message => message.body?.body?.id === id)).toBe(!muted);
		} finally {
			socket.terminate();
		}
	}

	expect((await request('create', { channelId: 'channel' }, 'channelswriteaccess')).status).toBe(204);
	await expect.poll(async () => (await resources.channelMuting.cache.get('alice'))?.has('channel')).toBe(true);
	// Stored rows now disagree with the cache: normal WS must use cached material.
	await resources.dataSource.getRepository(MiChannelMuting).clear();
	await observe(true);
	expect((await request('delete', { channelId: 'channel' }, 'channelswriteaccess')).status).toBe(204);
	await expect.poll(() => resources.redis.get('kvcache:channelMutingChannels:alice')).toBeNull();
	await observe(false);
});
test('Redis refresh failure preserves completed expiry deletion and rerun, matching source memory-before-Redis write behavior', async () => {
	const redis = new Redis({ ...database.config.redis, lazyConnect: true, enableOfflineQueue: false, retryStrategy: () => null });
	await redis.connect();
	const errors: unknown[] = [];
	const events: object[] = [];
	const store = createChannelMuteStore(resources.dataSource.manager);
	const cache = createChannelMuteCache({ redis, events: { register: () => () => { } }, read: store.read, onError: error => errors.push(error) });
	const runtime = createChannelMuteRuntime({ store, cache, id: database.config.id,
		onError: error => {
			errors.push(error);
		}, publish: async (type, body) => {
			events.push({ type, body });
		},
	});
	await resources.dataSource.getRepository(MiChannelMuting).insert({ id: 'redisfailure', userId: 'alice', channelId: 'channel', expiresAt: new Date(1) });
	await cache.fetch('alice');
	redis.disconnect();
	try {
		await runtime.eraseExpired(2);
		await runtime.idle();
		expect(await resources.dataSource.getRepository(MiChannelMuting).count()).toBe(0);
		expect(errors).toHaveLength(1);
		expect(events).toEqual([]);
		// The pinned cache sets memory before attempting Redis; the failed refresh still replaced local material.
		expect([...(await cache.get('alice'))!]).toEqual([]);
		await runtime.eraseExpired(2);
		await runtime.idle();
		expect(errors).toHaveLength(1);
		expect(events).toEqual([]);
		await expect(cache.get('uncached')).rejects.toThrow();
	} finally {
		await runtime.close();
	}
});
test('a PostgreSQL DELETE failure after selection preserves rows and cache; a later erase succeeds', async () => {
	const rows = resources.dataSource.getRepository(MiChannelMuting);
	await rows.insert({ id: 'deletefailure', userId: 'alice', channelId: 'channel', expiresAt: new Date(1) });
	await resources.channelMuting.cache.fetch('alice');
	await resources.dataSource.query(`CREATE FUNCTION channel_mute_delete_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected delete failure'; END $$`);
	await resources.dataSource.query('CREATE TRIGGER reject_channel_mute_delete BEFORE DELETE ON channel_muting FOR EACH ROW EXECUTE FUNCTION channel_mute_delete_failure()');
	try {
		await expect(resources.channelMuting.eraseExpired(2)).rejects.toThrow('injected delete failure');
		await resources.channelMuting.idle();
		expect(await rows.count()).toBe(1);
		expect([...(await resources.channelMuting.cache.get('alice'))!]).toEqual(['channel']);
	} finally {
		await resources.dataSource.query('DROP TRIGGER reject_channel_mute_delete ON channel_muting');
		await resources.dataSource.query('DROP FUNCTION channel_mute_delete_failure()');
	}
	await resources.channelMuting.eraseExpired(2);
	await resources.channelMuting.idle();
	expect(await rows.count()).toBe(0);
	expect([...(await resources.channelMuting.cache.get('alice'))!]).toEqual([]);
});
test('a future-expiry public POST saves its exact timestamp', async () => {
	const expiresAt = Date.now() + 60000;
	expect((await request('create', { channelId: 'channel', expiresAt })).status).toBe(204);
	expect((await resources.dataSource.getRepository(MiChannelMuting).findOneByOrFail({ userId: 'alice', channelId: 'channel' })).expiresAt?.getTime()).toBe(expiresAt);
	await expect.poll(() => resources.redis.get('kvcache:channelMutingChannels:alice')).toBe('["channel"]');
	expect((await request('delete', { channelId: 'channel' })).status).toBe(204);
	await expect.poll(() => resources.redis.get('kvcache:channelMutingChannels:alice')).toBeNull();
});
test('publication rejection is diagnostic after successful HTTP create and delete commits', async () => {
	const store = createChannelMuteStore(resources.dataSource.manager);
	const errors: unknown[] = [];
	const cache = createChannelMuteCache({ redis: resources.redis, read: store.read, events: { register: () => () => { } }, onError: error => {
		errors.push(error); 
	} });
	const channelMuting = createChannelMuteRuntime({
		store, cache, id: database.config.id, onError: error => {
			errors.push(error); 
		},
		publish: async () => {
			throw new Error('injected publish failure'); 
		},
	});
	const local = await listenHttp(createChannelMuteHttp({ dataSource: resources.dataSource, logger: resources.logger, channelMuting }), { port: 0 });
	const localUrl = `http://127.0.0.1:${(local.address() as {
		port: number;
	}).port}`;

	async function call(operation: string) {
		return fetch(`${localUrl}/api/channels/mute/${operation}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: 'alicetoken123456', channelId: 'channel' }) });
	}

	try {
		expect((await call('create')).status).toBe(204);
		await channelMuting.idle();
		expect(await resources.dataSource.getRepository(MiChannelMuting).count()).toBe(1);
		expect(errors).toHaveLength(1);
		await cache.fetch('alice');
		expect((await call('delete')).status).toBe(204);
		await channelMuting.idle();
		expect(await resources.dataSource.getRepository(MiChannelMuting).count()).toBe(0);
		expect(errors).toHaveLength(2);
		expect(errors.every(error => error instanceof Error && error.message === 'injected publish failure')).toBe(true);
	} finally {
		await closeHttp(local);
		await channelMuting.close();
		await resources.redis.del('kvcache:channelMutingChannels:alice');
	}
});
