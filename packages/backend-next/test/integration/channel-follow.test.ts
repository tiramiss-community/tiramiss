/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import {
	MiAccessToken,
	MiChannel,
	MiChannelFavorite,
	MiChannelFollowing,
	MiChannelMuting,
	MiMeta,
	MiUser,
} from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createTestDatabase } from '../helpers/database.js';
import { createTestLogger } from '../helpers/logger.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { createNoteTimelineReader } from '../../src/platform/database/note-timelines.js';
import { planNoteTimelines } from '../../src/modules/note/public.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { pinnedChannelEndpoint, pinnedChannelPagination } from '../helpers/channel-follow-source.js';
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;

let resources: Awaited<ReturnType<typeof connectResources>>;

let app: ReturnType<typeof createBackendHttpApp>;

let server: Server;

let url: string;

const ids = createIdCodec('aidx');

const token = 'chalicetoken1234';

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createTestLogger('channel-follow'));
	await resources.dataSource.getRepository(MiUser).insert([
		{ id: 'alice', username: 'alice', usernameLower: 'alice', token },
		{ id: 'bob', username: 'bob', usernameLower: 'bob', token: 'channelbobtoken1' },
	]);
	await resources.dataSource.getRepository(MiMeta).insert({ id: 'singleton' });
	await resources.dataSource.getRepository(MiAccessToken).insert([
		{
			id: 'write',
			userId: 'alice',
			token: 'channels-write-token',
			hash: 'channels-write-token',
			permission: ['write:channels'],
		},
		{
			id: 'read',
			userId: 'alice',
			token: 'channels-read-token',
			hash: 'channels-read-token',
			permission: ['read:channels'],
		},
	]);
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
	await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false, movedToUri: null });
	await resources.dataSource.getRepository(MiChannel).createQueryBuilder().delete().execute();
	await resources.channelFollowing.cache.delete('alice');
	await resources.dataSource
		.getRepository(MiChannel)
		.insert(
			['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id: `channel${id}`, userId: 'bob', name: id, usersCount: 7 })),
		);
});

function request(operation: string, input: object = {}, credential: string | null = token) {
	return fetch(`${url}/api/channels/${operation}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ i: credential, ...input }),
	});
}

async function follow(channelId = 'channela') {
	expect((await request('follow', { channelId })).status).toBe(204);
}

test('HTTP save emits refresh, duplicate has no additional event, unfollow retry deletes cache without changing counters', async () => {
	await resources.channelFollowing.cache.fetch('alice');
	await follow();
	await expect.poll(async () => (await resources.channelFollowing.cache.fetch('alice')).has('channela')).toBe(true);
	expect(await resources.redis.ttl('kvcache:userFollowingChannels:alice')).toBeGreaterThan(1700);
	const duplicate = await request('follow', { channelId: 'channela' });
	expect(duplicate.status).toBe(400);
	expect((await duplicate.json()).error).toMatchObject({
		code: 'ALREADY_FOLLOWING',
		id: '7db31665-651e-40c1-8e6e-28e9ad829a2d',
	});
	expect(await resources.dataSource.getRepository(MiChannelFollowing).count()).toBe(1);
	for (let i = 0; i < 2; i++) {
		expect((await request('unfollow', { channelId: 'channela' })).status).toBe(204);
		await expect.poll(() => resources.redis.get('kvcache:userFollowingChannels:alice')).toBeNull();
	}
	expect(await resources.channelFollowing.cache.fetch('alice')).toEqual(new Set());
	expect((await resources.dataSource.getRepository(MiChannel).findOneByOrFail({ id: 'channela' })).usersCount).toBe(7);
});

test.each(['follow', 'unfollow'])('unknown channel %s preserves endpoint-specific error', async (operation) => {
	const response = await request(operation, { channelId: 'unknown' });
	expect(response.status).toBe(400);
	expect((await response.json()).error).toMatchObject({
		code: 'NO_SUCH_CHANNEL',
		id: operation === 'follow' ? 'c0031718-d573-4e85-928e-10039f1fbb68' : '19959ee9-0153-4c51-bbd9-a98c49dc59d6',
	});
});

test('credential/scope/suspended/moved gates precede validation, moved followed remains allowed', async () => {
	for (const operation of ['follow', 'unfollow', 'followed']) {
		expect((await request(operation, {}, null)).status).toBe(401);
	}
	expect((await request('follow', {}, 'channels-read-token')).status).toBe(403);
	expect((await request('followed', {}, 'channels-write-token')).status).toBe(403);
	await resources.dataSource
		.getRepository(MiUser)
		.update('alice', { isSuspended: true, movedToUri: 'https://moved.test' });
	expect((await (await request('follow', {})).json()).error.code).toBe('YOUR_ACCOUNT_SUSPENDED');
	await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false });
	for (const operation of ['follow', 'unfollow']) {
		expect((await (await request(operation, {})).json()).error.code).toBe('YOUR_ACCOUNT_MOVED');
	}
	expect((await request('followed', {}, 'channels-read-token')).status).toBe(200);
});

for (const input of [
	{},
	{ limit: 2 },
	{ sinceId: 'channelb', limit: 2 },
	{ untilId: 'channele', limit: 2 },
	{ sinceId: 'channela', untilId: 'channelf' },
	{ sinceDate: 0 },
	{ untilDate: 1 },
	{ sinceId: 'channelb', untilDate: 1 },
]) {
	test(`followed channel-ID paging matches literal endpoint and QueryService ${JSON.stringify(input)}`, async () => {
		for (const channelId of ['channelb', 'channela', 'channelf', 'channelc', 'channele', 'channeld']) {
			await follow(channelId);
		}
		const source = await pinnedChannelEndpoint('followed', {
			channelFollowingsRepository: resources.dataSource.getRepository(MiChannelFollowing),
			queryService: { makePaginationQuery: pinnedChannelPagination(ids.newId) },
			channelEntityService: { pack: async (id: string) => id },
		}).callback({ limit: 5, ...input } as never, { id: 'alice' });
		const result = await (await request('followed', input)).json();
		expect(result.map((row: { id: string }) => row.id)).toEqual(source);
		expect(result.every((row: { isFollowing: boolean }) => row.isFollowing)).toBe(true);
	});
}

test('compact followed rendering includes viewer flags and pin IDs without detailed notes', async () => {
	await follow();
	await resources.dataSource
		.getRepository(MiChannel)
		.update('channela', { isArchived: true, pinnedNoteIds: ['missing'] });
	await resources.dataSource
		.getRepository(MiChannelFavorite)
		.insert({ id: 'fav', userId: 'alice', channelId: 'channela' });
	await resources.dataSource
		.getRepository(MiChannelMuting)
		.insert({ id: 'mute', userId: 'alice', channelId: 'channela', expiresAt: new Date(0) });
	const response = await request('followed');
	expect(response.status).toBe(200);
	const [row] = await response.json();
	expect(row).toMatchObject({
		id: 'channela',
		isFollowing: true,
		isFavorited: true,
		isMuting: true,
		hasUnreadNote: false,
		pinnedNoteIds: ['missing'],
		isArchived: true,
	});
	expect(row).not.toHaveProperty('pinnedNotes');
	expect(await (await request('followed', {}, 'channelbobtoken1')).json()).toEqual([]);
});

test('next channel post timeline candidates read the changed relationship', async () => {
	const reader = createNoteTimelineReader(resources.dataSource.manager, 1000);
	const candidates = async () =>
		planNoteTimelines(
			{
				id: 'note',
				userId: 'bob',
				userHost: null,
				visibility: 'public',
				visibleUserIds: [],
				replyId: null,
				replyUserId: null,
				replyUserHost: null,
				channelId: 'channela',
				fileIds: [],
			},
			{
				limits: { home: 100, channel: 100, list: 100, localUser: 100, remoteUser: 100 },
				followers: [],
				lists: [],
				channelFollowers: await reader.channelFollowers('channela'),
			},
		);
	expect(JSON.stringify(await candidates())).not.toContain('alice');
	await follow();
	expect(JSON.stringify(await candidates())).toContain('alice');
	expect((await request('unfollow', { channelId: 'channela' })).status).toBe(204);
	expect(JSON.stringify(await candidates())).not.toContain('alice');
});

test('failed insert leaves cache and relation unchanged; compact pin reads retain post-storage failure behavior', async () => {
	await resources.dataSource.query('ALTER TABLE channel_following RENAME TO unavailable_channel_following');
	try {
		expect((await request('follow', { channelId: 'channela' })).status).toBe(500);
	} finally {
		await resources.dataSource.query('ALTER TABLE unavailable_channel_following RENAME TO channel_following');
	}
	expect(await resources.dataSource.getRepository(MiChannelFollowing).count()).toBe(0);
	await follow();
	await resources.dataSource.getRepository(MiChannel).update('channela', { pinnedNoteIds: ['missing'] });
	await resources.dataSource.query('ALTER TABLE note RENAME TO unavailable_note');
	try {
		expect((await request('followed')).status).toBe(500);
	} finally {
		await resources.dataSource.query('ALTER TABLE unavailable_note RENAME TO note');
	}
});

test('empty followed skips channel materials and unpinned followed skips Note reads like the source', async () => {
	await resources.dataSource.query('ALTER TABLE channel RENAME TO unavailable_channel');
	try {
		const empty = await request('followed');
		expect(empty.status).toBe(200);
		expect(await empty.json()).toEqual([]);
	} finally {
		await resources.dataSource.query('ALTER TABLE unavailable_channel RENAME TO channel');
	}
	await follow();
	await resources.dataSource.query('ALTER TABLE note RENAME TO unavailable_note');
	try {
		const response = await request('followed');
		expect(response.status).toBe(200);
		expect((await response.json()).map((row: { id: string }) => row.id)).toEqual(['channela']);
	} finally {
		await resources.dataSource.query('ALTER TABLE unavailable_note RENAME TO note');
	}
});
