/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { MiAccessToken, MiChannel, MiChannelFavorite, MiChannelFollowing, MiChannelMuting, MiDriveFile, MiUser, MiUserProfile } from 'backend-upstream/entities';
import { WebSocket } from 'ws';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createTestLogger } from '../helpers/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { createPinnedMutedChannelList } from '../helpers/channel-mute-list-source.js';
import { createChannelMuteListStore } from '../../src/platform/database/channel-mute-list.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { openPostingWebSocket } from '../../src/composition/posting-websocket.js';
import { createPostingStream } from '../../src/platform/posting-stream.js';
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let server: Server;
let url: string;
let websocketServer: Awaited<ReturnType<typeof openPostingWebSocket>>;
const token = 'mutelistalice123';

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createTestLogger('channel-mute-list'));
	await resources.dataSource.getRepository(MiUser).insert([
		{ id: 'alice', username: 'alice', usernameLower: 'alice', token },
		{ id: 'bob', username: 'bob', usernameLower: 'bob', token: 'mutelistbob12345' },
	]);
	await resources.dataSource.getRepository(MiAccessToken).insert([
		{ id: 'readchannel', userId: 'alice', token: 'mute-list-read-token', hash: 'mute-list-read-token', permission: ['read:channels'] },
		{ id: 'writechannel', userId: 'alice', token: 'mute-list-write-token', hash: 'mute-list-write-token', permission: ['write:channels'] },
	]);
	await resources.dataSource.getRepository(MiUserProfile).insert({ userId: 'alice' });
	server = await listenHttp(createBackendHttpApp(resources, database.config), { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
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

async function request(credential: string | null = token, input: object = {}, bearer?: string) {
	return fetch(`${url}/api/channels/mute/list`, {
		method: 'POST', headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
		body: JSON.stringify({ i: credential, ...input }),
	});
}

test('ordinary authenticated HTTP lists no saved mutes as an empty array', async () => {
	const response = await request();
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual([]);
});

async function reset() {
	await resources.dataSource.getRepository(MiChannel).createQueryBuilder().delete().execute();
	await resources.dataSource.getRepository(MiUser).update('alice', { movedToUri: null, isSuspended: false });
}

test('literal list and packMany match ordinary HTTP for expiry, duplicates, viewer fields, banners and ordering', async () => {
	await reset();
	const manager = resources.dataSource.manager;
	const now = 1800000000000;
	await manager.getRepository(MiDriveFile).insert({ id: 'listbanner', userId: 'alice', storedInternal: true, name: 'banner.png', type: 'image/png', md5: 'listbanner', size: 10, url: 'https://files.test/list-banner' });
	const rows = [
		{ id: 'zchannel', expiresAt: null }, { id: 'achannel', expiresAt: new Date(now + 1) },
		{ id: 'pastchannel', expiresAt: new Date(now - 1) }, { id: 'equalchannel', expiresAt: new Date(now) },
		{ id: 'otherchannel', expiresAt: null, userId: 'bob' },
	];
	await manager.getRepository(MiChannel).insert(rows.map(row => ({
		id: row.id, userId: 'bob', name: row.id, description: '<channel>', isArchived: true, isSensitive: true,
		pinnedNoteIds: ['missingpin'], ...(row.id === 'zchannel' ? { bannerId: 'listbanner' } : {}),
	})));
	await manager.getRepository(MiChannelMuting).insert(rows.map((row, index) => ({ id: `muting${index}`, userId: row.userId ?? 'alice', channelId: row.id, expiresAt: row.expiresAt })));
	await manager.getRepository(MiChannelMuting).insert({ id: 'duplicate', userId: 'alice', channelId: 'zchannel', expiresAt: new Date(now + 1) });
	await manager.getRepository(MiChannelFollowing).insert({ id: 'following', followerId: 'alice', followeeId: 'zchannel' });
	await manager.getRepository(MiChannelFavorite).insert({ id: 'favorite', userId: 'alice', channelId: 'achannel' });
	const ids = createIdCodec(database.config.id);
	const expected = await createPinnedMutedChannelList(manager, now, ids.createdAtFromId)({}, { id: 'alice' });
	expect(expected.map(row => row.id)).toEqual(['achannel', 'zchannel']);
	const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
	try {
		const response = await request(token, { limit: 1, sinceId: 'zchannel', ignored: true });
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual(expected);
		expect(expected[0]).toMatchObject({ isFavorited: true, isFollowing: false, isMuting: true, hasUnreadNote: false, isArchived: true, isSensitive: true });
		expect(expected[1]).toMatchObject({ isFavorited: false, isFollowing: true, bannerUrl: 'https://files.test/list-banner' });
		expect(expected[0]).not.toHaveProperty('pinnedNotes');
		expect(await manager.getRepository(MiChannelMuting).count()).toBe(6);
	} finally {
		clock.mockRestore();
	}
});

test('strict expiry query preserves the source null/equal/future boundary in real PostgreSQL', async () => {
	await reset();
	const manager = resources.dataSource.manager;
	const now = 1800000000000;
	await manager.getRepository(MiChannel).insert(['before', 'equal', 'after', 'forever'].map(id => ({ id, userId: 'alice', name: id })));
	await manager.getRepository(MiChannelMuting).insert([-1, 0, 1, null].map((offset, index) => ({ id: `boundary${index}`, userId: 'alice', channelId: ['before', 'equal', 'after', 'forever'][index], expiresAt: offset === null ? null : new Date(now + offset) })));
	const store = createChannelMuteListStore(manager, { url: database.config.url, createdAtFromId: createIdCodec(database.config.id).createdAtFromId });
	for (const at of [now - 1, now, now + 1]) {
		const expected = await createPinnedMutedChannelList(manager, at, createIdCodec(database.config.id).createdAtFromId)({}, { id: 'alice' });
		expect((await store.list('alice', at)).map(row => row.id).sort()).toEqual(expected.map(row => row.id).sort());
	}
});

test('read permission, bearer precedence and suspended/moved gates apply before list input validation', async () => {
	await reset();
	for (const [credential, status] of [[null, 401], ['invalid-token', 401], ['mute-list-write-token', 403], ['mute-list-read-token', 200]] as const) {
		expect((await request(credential)).status).toBe(status);
	}
	expect((await request('invalid-token', {}, 'mute-list-read-token')).status).toBe(200);
	await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: true });
	const suspended = await request();
	expect(suspended.status).toBe(403);
	expect((await suspended.json()).error.code).toBe('YOUR_ACCOUNT_SUSPENDED');
	await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false, movedToUri: 'https://remote.test/moved' });
	const moved = await request('mute-list-write-token');
	expect(moved.status).toBe(403);
	expect((await moved.json()).error).toMatchObject({ code: 'YOUR_ACCOUNT_MOVED', kind: 'permission', id: '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31' });
	await reset();
	const get = await fetch(`${url}/api/channels/mute/list`);
	expect(get.status).toBe(405);
});

test('active list ignores warm cache material and leaves expired saved rows and cache intact', async () => {
	await reset();
	const manager = resources.dataSource.manager;
	await manager.getRepository(MiChannel).insert({ id: 'expired', userId: 'alice', name: 'expired' });
	await manager.getRepository(MiChannelMuting).insert({ id: 'expiredmute', userId: 'alice', channelId: 'expired', expiresAt: new Date(0) });
	await resources.channelMuting.cache.refresh('alice');
	expect(await resources.channelMuting.cache.get('alice')).toEqual(new Set(['expired']));
	const key = 'kvcache:channelMutingChannels:alice';
	const cached = await resources.redis.get(key);
	expect(await (await request()).json()).toEqual([]);
	expect(await resources.redis.get(key)).toBe(cached);
	expect(await resources.channelMuting.cache.get('alice')).toEqual(new Set(['expired']));
	expect(await manager.getRepository(MiChannelMuting).count()).toBe(1);
});

test('expiry refresh releases channel notes through the normal timeline socket while the active list stays empty', async () => {
	await reset();
	const manager = resources.dataSource.manager;
	await manager.getRepository(MiChannel).insert({ id: 'expiryflow', userId: 'alice', name: 'expiryflow' });
	await manager.getRepository(MiChannelFollowing).insert({ id: 'expiryfollow', followerId: 'alice', followeeId: 'expiryflow' });
	await manager.getRepository(MiChannelMuting).insert({ id: 'expiryflowmute', userId: 'alice', channelId: 'expiryflow', expiresAt: new Date(0) });
	await resources.channelMuting.cache.refresh('alice');
	const publisher = createPostingStream(resources.redis, database.config.url);

	async function observe(visible: boolean) {
		const socket = new WebSocket(`${url.replace('http:', 'ws:')}/streaming?i=${token}`);
		const messages: Array<{ type: string; body?: { body?: { id: string } } }> = [];
		socket.on('message', message => messages.push(JSON.parse(message.toString())));
		try {
			await new Promise<void>((resolve, reject) => {
				socket.once('open', resolve);
				socket.once('error', reject);
			});
			socket.send(JSON.stringify({ type: 'connect', body: { channel: 'homeTimeline', id: 'home', pong: true } }));
			socket.send(JSON.stringify({ type: 'connect', body: { channel: 'main', id: 'main', pong: true } }));
			await expect.poll(() => messages.filter(message => message.type === 'connected').length).toBe(2);
			const id = visible ? 'after-expiry' : 'before-expiry';
			await publisher.notes({ id, createdAt: new Date().toISOString(), userId: 'alice', user: { id: 'alice', host: null }, channelId: 'expiryflow', visibility: 'public', text: 'expiry', cw: null, fileIds: [], reactions: {} });
			await publisher.main('alice', 'reply', { id: 'expiry-barrier' });
			await expect.poll(() => messages.some(message => message.body?.body?.id === 'expiry-barrier')).toBe(true);
			expect(messages.some(message => message.body?.body?.id === id)).toBe(visible);
		} finally {
			socket.terminate();
		}
	}

	expect(await (await request()).json()).toEqual([]);
	await observe(false);
	await resources.channelMuting.eraseExpired(Date.now());
	await resources.channelMuting.idle();
	expect(await manager.getRepository(MiChannelMuting).count()).toBe(0);
	expect(await resources.channelMuting.cache.get('alice')).toEqual(new Set());
	await observe(true);
	expect(await (await request()).json()).toEqual([]);
});

test.each(['channel_muting', 'drive_file', 'note'])('source and HTTP expose %s read failure without mutating rows, including an empty list', async table => {
	await reset();
	const manager = resources.dataSource.manager;
	await manager.query(`ALTER TABLE "${table}" RENAME TO unavailable_list_table`);
	try {
		await expect(createPinnedMutedChannelList(manager, Date.now(), createIdCodec(database.config.id).createdAtFromId)({}, { id: 'alice' })).rejects.toThrow();
		const response = await request();
		expect(response.status).toBe(500);
		expect((await response.json()).error.code).toBe('INTERNAL_ERROR');
	} finally {
		await manager.query(`ALTER TABLE unavailable_list_table RENAME TO "${table}"`);
	}
	expect(await manager.getRepository(MiChannel).count()).toBe(0);
	expect(await (await request()).json()).toEqual([]);
});
