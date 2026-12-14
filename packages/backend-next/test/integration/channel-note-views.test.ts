/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { MiBlocking, MiChannel, MiChannelMuting, MiMeta, MiMuting, MiNote, MiRenoteMuting, MiUser, MiUserProfile } from 'backend-upstream/entities';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { isChannelRelated } from '../../src/modules/channel/note-relation.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { createChannelNoteViewsSource, sourceIsChannelRelated } from '../helpers/channel-note-views-source.js';
import { createTestDatabase } from '../helpers/database.js';
import { createTestLogger } from '../helpers/logger.js';

const codec = createIdCodec('aidx');
const now = Date.UTC(2026, 11, 14);
const id = () => codec.newId(now);
const users = { viewer: id(), owner: id(), muted: id(), blocker: id(), suspended: id(), blockedHost: id(), remote: id() };
type User = keyof typeof users;
const token = (name: User) => `ff${users[name].slice(2)}`;
const channelPath = '/api/channels/timeline';
const featuredPath = '/api/users/featured-notes';
const cachePrivate = 'private, max-age=0, must-revalidate';
const cachePublic = 'public, max-age=3600';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let meta: MiMeta;
let nextServer: ReturnType<typeof serve>;
let sourceServer: ReturnType<typeof serve>;
let channelId: string;
let otherChannelId: string;
let expiredChannelId: string;
let sequence = 0;
const db = () => resources.dataSource.manager;
const listKey = () => `list:channelTimeline:${channelId}`;
const rankKey = (user = users.owner, offset = 0) =>
	`featuredPerUserNotesRanking:${user}:${Math.floor((Date.now() - Date.UTC(2023, 0, 1)) / 604800000) + offset}`;
const known = new Map<string, MiNote>();

async function settings(patch: Partial<MiMeta>) {
	await db().getRepository(MiMeta).update(meta.id, patch);
	Object.assign(meta, await resources.meta.fetch(true));
}

async function note(text: string | null, user: User = 'owner', extra: Partial<MiNote> = {}) {
	const author = await db().getRepository(MiUser).findOneByOrFail({ id: users[user] });
	const reply = extra.replyId ? known.get(extra.replyId) : undefined;
	const renote = extra.renoteId ? known.get(extra.renoteId) : undefined;
	const row = db().getRepository(MiNote).create({
		id: codec.newId(now - 86_400_000 + ++sequence * 1000), userId: author.id, userHost: author.host,
		text, visibility: 'public', localOnly: true,
		replyUserId: reply?.userId, replyUserHost: reply?.userHost,
		renoteUserId: renote?.userId, renoteUserHost: renote?.userHost, renoteChannelId: renote?.channelId,
		...extra,
	});
	await db().getRepository(MiNote).insert(row);
	known.set(row.id, row);
	return row;
}

async function listen(fetch: Parameters<typeof serve>[0]['fetch']) {
	const server = serve({ fetch, hostname: '127.0.0.1', port: 0 });
	await once(server, 'listening');
	return server;
}

function close(server: ReturnType<typeof serve>) {
	return new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

async function request(server: ReturnType<typeof serve>, path: string, input: object | string, authorization?: string) {
	const { port } = server.address() as { port: number };
	const get = typeof input === 'string';
	const response = await fetch(`http://127.0.0.1:${port}${path}${get ? input : ''}`, {
		method: get ? 'GET' : 'POST',
		body: get ? undefined : JSON.stringify(input),
		headers: { 'Content-Type': 'application/json', ...(authorization === undefined ? {} : { Authorization: `Bearer ${authorization}` }) },
	});
	const text = await response.text();
	return { status: response.status, cache: response.headers.get('Cache-Control'), body: text ? JSON.parse(text) : null };
}

interface NoteView {
	id: string;
	text: string | null;
	isHidden?: boolean;
	channelId?: string;
	reply?: NoteView;
	renote?: NoteView;
}

async function compareTimeline(input: object, expected: string[], viewer?: User) {
	const auth = viewer === undefined ? undefined : token(viewer);
	const params = { channelId, ...input };
	const old = await request(sourceServer, channelPath, params, auth);
	const current = await request(nextServer, channelPath, params, auth);
	expect(old).toEqual({ status: 200, cache: cachePrivate, body: expected });
	const rows = current.body as NoteView[];
	expect({ ...current, body: rows.map(row => row.id) }).toEqual(old);
	return rows;
}

async function compareFeatured(input: object | string, expected: readonly { id: string; text: string | null; hidden?: boolean }[], viewer?: User) {
	const auth = viewer === undefined ? undefined : token(viewer);
	const params = typeof input === 'string' ? `?userId=${users.owner}${input}` : { userId: users.owner, ...input };
	const old = await request(sourceServer, featuredPath, params, auth);
	const current = await request(nextServer, featuredPath, params, auth);
	const cache = typeof input === 'string' && viewer === undefined ? cachePublic : cachePrivate;
	expect(old).toEqual({ status: 200, cache, body: expected.map(({ id, text, hidden = false }) => ({ id, text, isHidden: hidden })) });
	const rows = current.body as NoteView[];
	expect({ ...current, body: rows.map(row => ({ id: row.id, text: row.text, isHidden: row.isHidden ?? false })) }).toEqual(old);
	return rows;
}

async function create(input: object, user: User) {
	const response = await request(nextServer, '/api/notes/create', { ...input, localOnly: true, i: token(user) });
	expect(response.status, JSON.stringify(response.body)).toBe(200);
	await resources.notePostSave.idle();
	return response.body.createdNote as NoteView;
}

beforeAll(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(now);
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	database.config.redisForTimelines = { ...database.config.redis, db: 6 };
	resources = await connectResources(database.config, createTestLogger('channel-note-views', () => {}));
	meta = { ...await resources.meta.fetch() };
	for (const name of Object.keys(users) as User[]) {
		const host = name === 'blockedHost' ? 'child.blocked.test' : name === 'remote' ? 'remote.test' : null;
		await db().getRepository(MiUser).insert({ id: users[name], token: token(name), username: name, usernameLower: name.toLowerCase(), host, isSuspended: name === 'suspended' });
		await db().getRepository(MiUserProfile).insert({ userId: users[name], mutedInstances: name === 'viewer' ? ['remote.test'] : [] });
	}
	await db().getRepository(MiBlocking).insert({ id: id(), blockerId: users.blocker, blockeeId: users.viewer });
	await db().getRepository(MiMuting).insert({ id: id(), muterId: users.viewer, muteeId: users.muted });
	await db().getRepository(MiRenoteMuting).insert({ id: id(), muterId: users.viewer, muteeId: users.owner });
	await settings({ rootUserId: users.owner, blockedHosts: ['blocked.test'], enableReactionsBuffering: false });
	nextServer = await listen(createBackendHttpApp(resources, database.config).fetch);
	sourceServer = await listen(createChannelNoteViewsSource(db(), resources.redis, resources.timelinesRedis, codec.newId, codec.createdAtFromId, meta).fetch);
});

beforeEach(async () => {
	known.clear();
	channelId = id();
	otherChannelId = id();
	expiredChannelId = id();
	await db().getRepository(MiChannel).insert([channelId, otherChannelId, expiredChannelId].map(channelId => ({
		id: channelId, userId: users.owner, name: 'channel', isArchived: true, isSensitive: true,
	})));
	await settings({ enableFanoutTimeline: true, enableFanoutTimelineDbFallback: false, ugcVisibilityForVisitor: 'all' });
	await resources.redis.del(rankKey(), rankKey(users.owner, -1), rankKey(users.blocker));
});

afterEach(async () => {
	await resources.notePostSave.idle();
	vi.restoreAllMocks();
});

afterAll(async () => {
	await Promise.all([nextServer, sourceServer].filter(Boolean).map(close));
	await resources?.close();
	await database?.close();
	vi.useRealTimers();
});

test('both HTTP contracts enforce input, token, methods, cache and missing-channel errors', async () => {
	for (const [path, input, status, code, auth] of [
		[channelPath, {}, 400, 'INVALID_PARAM'],
		[channelPath, { channelId: id() }, 400, 'NO_SUCH_CHANNEL'],
		[channelPath, '?channelId=unknown', 405, undefined],
		[channelPath, { channelId, limit: 0 }, 400, 'INVALID_PARAM'],
		[channelPath, { channelId }, 401, 'AUTHENTICATION_FAILED', 'bad-token'],
		[featuredPath, {}, 400, 'INVALID_PARAM'],
		[featuredPath, '?limit=broken', 400, 'INVALID_PARAM'],
		[featuredPath, { userId: users.owner, i: '' }, 401, 'AUTHENTICATION_FAILED'],
		[featuredPath, { userId: users.owner, limit: 101 }, 400, 'INVALID_PARAM'],
	] as const) {
		for (const server of [sourceServer, nextServer]) {
			const result = await request(server, path, input, auth);
			expect(result.status).toBe(status);
			expect(result.cache).toBe(cachePrivate);
			expect(result.body?.error?.code).toBe(code);
			if (code === 'NO_SUCH_CHANNEL') {
				expect(result.body.error).toMatchObject({ id: '4d0eeeba-a02c-4c3c-9966-ef60d38d2e7f', message: 'No such channel.' });
			}
		}
	}
	await compareFeatured('', []);
	await compareFeatured('', [], 'viewer');
	await compareFeatured({ userId: id() }, []);
	await compareTimeline({}, []);
});

test.each([false, true])('channel visibility and muted authors in the %s fanout setting', async enableFanoutTimeline => {
	await settings({ enableFanoutTimeline });
	const local = await note('local', 'owner', { channelId });
	const remote = await note('remote', 'remote', { channelId });
	const muted = await note('muted', 'muted', { channelId });
	const blocker = await note('blocker', 'blocker', { channelId });
	const suspended = await note('suspended', 'suspended', { channelId });
	const deniedHost = await note('blocked host', 'blockedHost', { channelId });
	const privateNote = await note('private', 'owner', { channelId, visibility: 'specified' });
	const reply = await note('reply', 'owner', { channelId, replyId: local.id });
	await resources.timelinesRedis.rpush(listKey(), reply.id, privateNote.id, deniedHost.id, suspended.id, blocker.id, muted.id, remote.id, local.id);
	const guest = await compareTimeline({}, [reply.id, privateNote.id, blocker.id, muted.id, remote.id, local.id]);
	expect(guest[0]).toMatchObject({ channelId, reply: { id: local.id, text: local.text } });
	expect(guest[1]).toMatchObject({ text: null, isHidden: true });
	await compareTimeline({}, [reply.id, privateNote.id, local.id], 'viewer');
	await settings({ ugcVisibilityForVisitor: 'local' });
	await compareTimeline({}, [reply.id, privateNote.id, blocker.id, muted.id, local.id]);
	await settings({ ugcVisibilityForVisitor: 'none' });
	await compareTimeline({}, []);
	await compareTimeline({}, [reply.id, privateNote.id, local.id], 'viewer');
});

test('channel fanout and DB distinguish same-channel, cross-channel and expired mute targets', async () => {
	await db().getRepository(MiChannelMuting).insert([
		{ id: id(), userId: users.viewer, channelId },
		{ id: id(), userId: users.viewer, channelId: otherChannelId },
		{ id: id(), userId: users.viewer, channelId: expiredChannelId, expiresAt: new Date(now - 1) },
	]);
	// Use the existing cache consumer to reload after direct DB seeding.
	await resources.channelMuting.cache.delete(users.viewer);
	const local = await note('local', 'owner', { channelId });
	const mutedChannel = await note('other', 'owner', { channelId: otherChannelId });
	const expiredChannel = await note('expired', 'owner', { channelId: expiredChannelId });
	const same = await note('same', 'owner', { channelId, renoteId: local.id });
	const other = await note('cross', 'owner', { channelId, renoteId: mutedChannel.id });
	const expired = await note('expired quote', 'owner', { channelId, renoteId: expiredChannel.id });
	const renote = await note(null, 'owner', { channelId, renoteId: local.id });
	await resources.timelinesRedis.rpush(listKey(), renote.id, expired.id, other.id, same.id, local.id);
	const fanout = await compareTimeline({}, [same.id, local.id], 'viewer');
	expect(fanout[0]).toMatchObject({ renote: { id: local.id, channelId } });
	await settings({ enableFanoutTimeline: false });
	await compareTimeline({}, [renote.id, expired.id, same.id, local.id], 'viewer');

	const ids = new Set([channelId, otherChannelId]);
	for (const root of [null, channelId, expiredChannelId]) {
		for (const renamed of [null, channelId, otherChannelId, expiredChannelId]) {
			const related = { channelId: root, renote: renamed === null ? null : { channelId: renamed } };
			for (const ignored of [false, true]) {
				expect(isChannelRelated(related, ids, ignored)).toBe(sourceIsChannelRelated(related, ids, ignored));
			}
		}
	}
});

test('timeline bounds are exclusive and Redis shortage uses DB even when the global fallback flag is off', async () => {
	const first = await note('first', 'owner', { channelId });
	const second = await note('second', 'owner', { channelId });
	const third = await note('third', 'owner', { channelId });
	const fourth = await note('fourth', 'owner', { channelId });
	await compareTimeline({}, [fourth.id, third.id, second.id, first.id]);
	await resources.timelinesRedis.rpush(listKey(), fourth.id, fourth.id, third.id, id());
	await compareTimeline({ allowPartial: true, limit: 4 }, [fourth.id, third.id]);
	await compareTimeline({ limit: 4 }, [fourth.id, third.id, second.id, first.id]);
	await compareTimeline({ sinceId: first.id, limit: 2 }, [second.id, third.id]);
	await compareTimeline({ untilId: fourth.id }, [third.id, second.id, first.id]);
	await compareTimeline({ sinceId: first.id, untilDate: codec.createdAtFromId(fourth.id) - 1 }, [third.id, second.id]);
	await compareTimeline({ untilId: fourth.id, sinceDate: codec.createdAtFromId(second.id) + 1 }, [third.id]);
});

test('malformed channel Redis list fails over HTTP and can be repaired without manual cache invalidation', async () => {
	const saved = await note('fallback', 'owner', { channelId });
	await resources.timelinesRedis.set(listKey(), 'wrong type');
	for (const server of [sourceServer, nextServer]) {
		const result = await request(server, channelPath, { channelId });
		expect(result.status).toBe(500);
		expect(result.body.error.code).toBe('INTERNAL_ERROR');
	}
	await resources.timelinesRedis.del(listKey());
	await compareTimeline({}, [saved.id]);
});

test('user featured sorts candidates by id before limiting and skips missing rows without refill', async () => {
	const first = await note('older');
	const second = await note('middle');
	const third = await note('newer');
	const missing = id();
	await resources.redis.zadd(rankKey(), 120, first.id, 1, second.id, 90, missing);
	await resources.redis.zadd(rankKey(users.owner, -1), 1, third.id, 130, second.id);
	await compareFeatured({ limit: 2 }, [third]);
	await compareFeatured({ limit: 1 }, []);
	await compareFeatured(`&untilId=${missing}&limit=2`, [third, second]);
	await compareFeatured({ untilId: third.id }, [second, first], 'viewer');
});

test('user featured defaults to ten selected ids and honors an explicit GET limit', async () => {
	const rows = [];
	for (let index = 0; index < 12; index++) {
		rows.unshift(await note(`ranked note ${index}`));
	}
	await resources.redis.zadd(rankKey(), ...rows.flatMap(({ id }, index) => [index, id]));
	await compareFeatured('', rows.slice(0, 10));
	await compareFeatured('&limit=12', rows, 'viewer');
});

test('user featured reads inclusive Redis rank 50 from each window and excludes rank 51', async () => {
	const excluded = await note('rank 51');
	const included = await note('rank 50');
	const previous = await note('previous rank 50');
	const filler = Array.from({ length: 50 }, () => id());
	await resources.redis.zadd(rankKey(), 1, excluded.id, 2, included.id, ...filler.flatMap(value => [3, value]));
	await resources.redis.zadd(rankKey(users.owner, -1), 1, excluded.id, 2, previous.id, ...filler.flatMap(value => [3, value]));
	await compareFeatured({ untilId: filler.sort()[0], limit: 100 }, [previous, included]);
});

test('user featured applies incoming blocks, relationship mutes and suspension before packing', async () => {
	const target = await note('target', 'muted');
	const block = await note('block', 'blocker');
	const suspended = await note('suspended', 'suspended');
	const remoteBlock = await note('remote', 'blockedHost');
	const included = await note('muted root without a different muted target', 'muted', { replyId: target.id });
	const muteReply = await note('muted reply', 'owner', { replyId: target.id });
	const blockQuote = await note('block quote', 'owner', { renoteId: block.id });
	const suspendedReply = await note('suspended reply', 'owner', { replyId: suspended.id });
	const blockedHostQuote = await note('blocked host quote', 'owner', { renoteId: remoteBlock.id });
	const healthy = await note('healthy');
	await resources.redis.zadd(rankKey(), ...[included, muteReply, blockQuote, suspendedReply, blockedHostQuote, healthy, suspended, remoteBlock].flatMap(({ id }, i) => [i, id]));
	await compareFeatured({}, [healthy, included], 'viewer');
	await compareFeatured({ limit: 5 }, [healthy], 'viewer');
	await compareFeatured({ untilId: healthy.id, limit: 2 }, [], 'viewer');

	// Both return before rank access when the requested author has blocked the viewer.
	await resources.redis.set(rankKey(users.blocker), 'not a sorted set');
	await compareFeatured({ userId: users.blocker }, [], 'viewer');
});

test('user featured retains invisible note IDs while masking the note, and keeps remote candidates for guest local UGC', async () => {
	const privateNote = await note('private', 'owner', { visibility: 'specified', visibleUserIds: [users.viewer] });
	const remote = await note('remote', 'remote');
	await resources.redis.zadd(rankKey(), 5, privateNote.id, 1, remote.id);
	await settings({ ugcVisibilityForVisitor: 'local' });
	await compareFeatured('', [remote, { id: privateNote.id, text: null, hidden: true }]);
	await compareFeatured({}, [remote, privateNote], 'viewer');
	await settings({ ugcVisibilityForVisitor: 'none' });
	await compareFeatured({}, [remote, privateNote].map(({ id }) => ({ id, text: null, hidden: true })));
});

test('user featured distinguishes empty cache from the approved Redis failure response', async () => {
	await compareFeatured({}, []);
	const healthy = await note('previous window');
	await resources.redis.zadd(rankKey(users.owner, -1), 10, healthy.id);
	await resources.redis.set(rankKey(), 'not a sorted set');
	const source = await request(sourceServer, featuredPath, { userId: users.owner });
	const next = await request(nextServer, featuredPath, { userId: users.owner });
	expect(source).toMatchObject({ status: 200, body: [{ id: healthy.id }] });
	expect(next).toMatchObject({ status: 500, body: { error: { code: 'INTERNAL_ERROR' } } });
	await resources.redis.del(rankKey());
	await compareFeatured({}, [healthy]);
});

test('normal channel posting and normal renote production feed the new HTTP readers', async () => {
	vi.spyOn(Math, 'random').mockReturnValue(0.1);
	await db().getRepository(MiChannel).update(channelId, { isArchived: false, isSensitive: false });
	const posted = await create({ text: 'posted into channel', channelId }, 'owner');
	expect(await resources.timelinesRedis.lrange(listKey(), 0, -1)).toContain(posted.id);
	expect(await resources.redis.exists(listKey())).toBe(0);
	await compareTimeline({ allowPartial: true }, [posted.id]);

	const original = await create({ text: 'ranked by ordinary Renote' }, 'owner');
	await create({ renoteId: original.id }, 'viewer');
	expect(await resources.redis.zscore(rankKey(), original.id)).toBe('5');
	expect(await resources.timelinesRedis.exists(rankKey())).toBe(0);
	await compareFeatured({}, [original]);
});
