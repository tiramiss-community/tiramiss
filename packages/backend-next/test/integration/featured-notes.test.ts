/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { MiBlocking, MiChannel, MiChannelMuting, MiMeta, MiMuting, MiNote, MiRenoteMuting, MiUser, MiUserProfile } from 'backend-upstream/entities';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createFeaturedRanking } from '../../src/platform/featured-ranking.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { createTestDatabase } from '../helpers/database.js';
import { createTestLogger } from '../helpers/logger.js';
import { createFeaturedSourceApp, createFeaturedSourceRanking } from '../helpers/featured-notes-source.js';

const epoch = Date.UTC(2023, 0, 1);
const day = 86400000;
const boundary = epoch + 3 * 7 * 70 * day;
const codec = createIdCodec('aidx');
const id = () => codec.newId(boundary);
const users = { viewer: id(), owner: id(), muted: id(), blocker: id(), suspended: id(), blockedHost: id(), remote: id() };
type User = keyof typeof users;
const token = (name: User) => `ft${users[name].slice(2)}`;
const channelId = id();
const emptyChannel = id();
const global = 'featuredGlobalNotesRanking';
const channel = `featuredInChannelNotesRanking:${channelId}`;
const perUser = `featuredPerUserNotesRanking:${users.owner}`;
const key = (group: string, days: number, offset = 0) => `${group}:${Math.floor((Date.now() - epoch) / (days * day)) + offset}`;
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let meta: MiMeta;
let nextServer: ReturnType<typeof serve>;
let sourceServer: ReturnType<typeof serve>;
const db = () => resources.dataSource.manager;
let noteSequence = 0;
const known = new Map<string, MiNote>();
const endpoint = '/api/notes/featured';

async function addNote(name: string, user: User = 'owner', extra: Partial<MiNote> = {}) {
	const author = await db().getRepository(MiUser).findOneByOrFail({ id: users[user] });
	const reply = extra.replyId ? known.get(extra.replyId) : undefined;
	const renote = extra.renoteId ? known.get(extra.renoteId) : undefined;
	const note = db().getRepository(MiNote).create({
		id: codec.newId(boundary - day + ++noteSequence * 1000), userId: author.id, userHost: author.host, text: name,
		visibility: 'public', localOnly: true,
		replyUserId: reply?.userId, replyUserHost: reply?.userHost, renoteUserId: renote?.userId, renoteUserHost: renote?.userHost,
		...extra,
	});
	await db().getRepository(MiNote).insert(note);
	known.set(note.id, note);
	return note.id;
}

async function setting(value: MiMeta['ugcVisibilityForVisitor']) {
	await db().getRepository(MiMeta).update(meta.id, { ugcVisibilityForVisitor: value });
	Object.assign(meta, await resources.meta.fetch(true));
}

async function listen(fetcher: Parameters<typeof serve>[0]['fetch']) {
	const server = serve({ fetch: fetcher, hostname: '127.0.0.1', port: 0 });
	await once(server, 'listening');
	return server;
}

function close(server: ReturnType<typeof serve>) {
	return new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

async function request(server: ReturnType<typeof serve>, input: object | string = {}, userToken?: string, path = endpoint) {
	const { port } = server.address() as { port: number };
	const get = typeof input === 'string';
	const response = await fetch(`http://127.0.0.1:${port}${path}${get ? input : ''}`, {
		method: get ? 'GET' : 'POST',
		body: get ? undefined : JSON.stringify(input),
		headers: { 'Content-Type': 'application/json', ...(userToken ? { Authorization: `Bearer ${userToken}` } : {}) },
	});
	const body = await response.json();
	return { status: response.status, cache: response.headers.get('Cache-Control'), body };
}

async function compare(input: object | string, expected: string[], user?: User, publicCache = false) {
	const userToken = user ? token(user) : undefined;
	const source = await request(sourceServer, input, userToken);
	const result = await request(nextServer, input, userToken);
	expect(source).toEqual({ status: 200, cache: publicCache ? 'public, max-age=3600' : 'private, max-age=0, must-revalidate', body: expected });
	const rows = result.body as { id: string; text: string | null; isHidden?: boolean; reply?: { id: string }; renote?: { id: string } }[];
	expect({ ...result, body: rows.map(row => row.id) }).toEqual(source);
	return rows;
}

beforeAll(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(boundary);
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	database.config.redisForTimelines = { ...database.config.redis, db: 6 };
	resources = await connectResources(database.config, createTestLogger('featured-notes', () => {}));
	meta = { ...await resources.meta.fetch() };
	await db().getRepository(MiMeta).update(meta.id, { blockedHosts: ['blocked.test'], enableReactionsBuffering: false });

	for (const name of Object.keys(users) as User[]) {
		const host = name === 'blockedHost' ? 'sub.blocked.test' : name === 'remote' ? 'remote.test' : null;
		await db().getRepository(MiUser).insert({ id: users[name], username: name, usernameLower: name.toLowerCase(), token: token(name), host, isSuspended: name === 'suspended' });
		await db().getRepository(MiUserProfile).insert({ userId: users[name], mutedInstances: name === 'viewer' ? ['remote.test'] : [] });
	}
	await db().getRepository(MiMeta).update(meta.id, { rootUserId: users.owner });
	await db().getRepository(MiBlocking).insert({ id: id(), blockerId: users.blocker, blockeeId: users.viewer });
	await db().getRepository(MiMuting).insert({ id: id(), muterId: users.viewer, muteeId: users.muted });
	await db().getRepository(MiRenoteMuting).insert({ id: id(), muterId: users.viewer, muteeId: users.owner });
	await db().getRepository(MiChannel).insert({ id: channelId, userId: users.owner, name: 'Ranked channel' });
	await db().getRepository(MiChannelMuting).insert({ id: id(), userId: users.viewer, channelId });
});

beforeEach(async () => {
	vi.setSystemTime(boundary);
	await setting('all');
	await resources.redis.del(...([[global, 3], [channel, 3], [perUser, 7]] as const).flatMap(([group, days]) =>
		[-2, -1, 0, 1].map(offset => key(group, days, offset))));
	nextServer = await listen(createBackendHttpApp(resources, database.config).fetch);
	sourceServer = await listen(createFeaturedSourceApp(db(), resources.redis, meta).fetch);
});

afterEach(async () => {
	vi.restoreAllMocks();
	await Promise.all([nextServer, sourceServer].filter(Boolean).map(close));
});

afterAll(async () => {
	vi.useRealTimers();
	await resources?.close();
	await database?.close();
});

test.each([
	[global, 3, { kind: 'global' }, 100],
	[channel, 3, { kind: 'channel', channelId }, 50],
	[perUser, 7, { kind: 'user', userId: users.owner }, 50],
] as const)('%s uses two inclusive windows at the %i-day boundary', async (group, days, scope, cap) => {
	const redis = resources.redis;
	const source = createFeaturedSourceRanking(redis);
	const next = createFeaturedRanking(redis, Date.now);
	const readSource = (threshold: number) => scope.kind === 'global' ? source.getGlobalNotesRanking(threshold)
		: scope.kind === 'channel' ? source.getInChannelNotesRanking(scope.channelId, threshold)
			: source.getPerUserNotesRanking(scope.userId, threshold);
	await redis.zadd(key(group, days, -2), 900, 'expired');
	await redis.zadd(key(group, days, -1), 200, 'shared', 7, 'previous', 7, 'previous-tie');
	await redis.zadd(key(group, days), 100, 'first', 10, 'shared', 5, 'last', 1, 'excluded');
	const expected = ['first', 'shared', 'last', 'previous-tie', 'previous'];
	expect(await readSource(2)).toEqual(expected);
	expect(await next.read(scope, 2)).toEqual(expected);

	for (let index = 0; index <= cap; index++) {
		await redis.zadd(key(group, days), 20, `candidate-${String(index).padStart(3, '0')}`);
	}
	const bounded = await readSource(cap);
	expect(bounded).toHaveLength(cap + 4);
	expect(bounded.slice(0, 3)).toEqual(['first', `candidate-${String(cap).padStart(3, '0')}`, `candidate-${String(cap - 1).padStart(3, '0')}`]);
	expect(await next.read(scope, cap)).toEqual(bounded);

	vi.setSystemTime(boundary - 1);
	expect(await readSource(2)).toEqual(['shared', 'previous-tie', 'previous', 'expired']);
	expect(await next.read(scope, 2)).toEqual(await readSource(2));
	vi.setSystemTime(boundary + days * day);
	expect(await next.read(scope, cap)).toEqual(await readSource(cap));
	expect(await next.read(scope, cap)).not.toContain('previous');
});

test('public GET and POST apply cursor, ID order, default limit, and response cache headers', async () => {
	const sorted = [];
	for (let index = 0; index < 12; index++) {
		sorted.unshift(await addNote(`note-${index}`));
	}
	await resources.redis.zadd(key(global, 3), ...sorted.flatMap((noteId, index) => [index, noteId]));
	await resources.redis.zadd(key(global, 3, -1), 100, id(), 4, sorted[3]);
	await compare({}, sorted.slice(0, 10));
	await compare('?limit=2', sorted.slice(0, 2), undefined, true);
	await compare(`?limit=2&untilId=${sorted[2]}`, sorted.slice(3, 5), 'viewer');
	await compare({ channelId: null, limit: 100 }, sorted);
	await compare({ channelId: emptyChannel }, []);
	await compare({ untilId: sorted.at(-1) }, []);

	for (const [input, userToken, status, code] of [
		[{ limit: 101 }, undefined, 400, 'INVALID_PARAM'],
		[{ channelId: '!' }, undefined, 400, 'INVALID_PARAM'],
		[{ untilId: null }, undefined, 400, 'INVALID_PARAM'],
		['?limit=bad', undefined, 400, 'INVALID_PARAM'],
		[{}, 'wrong-token', 401, 'AUTHENTICATION_FAILED'],
		[{ i: '' }, undefined, 401, 'AUTHENTICATION_FAILED'],
	] as const) {
		for (const server of [sourceServer, nextServer]) {
			const response = await request(server, input, userToken);
			expect(response).toMatchObject({ status, body: { error: { code } } });
		}
	}
});

test('global and channel ranking caps count missing rows and prevent DB fallback', async () => {
	const lower = await addNote('outside ranking threshold');
	const survivor = await addNote('previous window survivor');
	for (const [group, cap] of [[global, 100], [channel, 50]] as const) {
		await resources.redis.zadd(key(group, 3), ...Array.from({ length: cap + 1 }, () => [500, id()]).flat());
		await resources.redis.zadd(key(group, 3), 1, lower);
		await resources.redis.zadd(key(group, 3, -1), 1, survivor);
		await compare({ ...(group === channel ? { channelId } : {}), limit: 1 }, [survivor]);
	}
});

test('direct relations, blocked hosts, suspension, and visitor UGC filter before limit', async () => {
	const keep = await addNote('ordinary');
	const remote = await addNote('remote', 'remote');
	const muted = await addNote('muted', 'muted');
	const blocker = await addNote('blocker', 'blocker');
	const suspended = await addNote('suspended', 'suspended');
	const blockedHost = await addNote('blockedHost', 'blockedHost');
	const nestedMuted = await addNote('reply to muted', 'owner', { replyId: muted });
	const quoteNestedMuted = await addNote('quote reply to muted', 'owner', { renoteId: nestedMuted, channelId });
	const replyMuted = await addNote('reply to muted with missing author columns', 'owner', { replyId: muted, replyUserId: null });
	const quoteBlocker = await addNote('quote blocker', 'owner', { renoteId: blocker });
	const replySuspended = await addNote('reply suspended', 'owner', { replyId: suspended });
	const quoteBlockedHost = await addNote('quote blocked host', 'owner', { renoteId: blockedHost });
	const pureRenote = await addNote('Renote-muted owner remains', 'owner', { renoteId: keep, text: null });
	const guestAll = [pureRenote, quoteBlocker, replyMuted, quoteNestedMuted, nestedMuted, blocker, muted, remote, keep];
	const viewerAll = [pureRenote, quoteNestedMuted, remote, keep];
	await resources.redis.zadd(key(channel, 3), ...[...guestAll, blockedHost, suspended, replySuspended, quoteBlockedHost].flatMap(noteId => [1, noteId]));
	await compare({ channelId, limit: 100 }, guestAll);
	const rows = await compare({ channelId, limit: 100 }, viewerAll, 'viewer');
	expect(rows[0].renote?.id).toBe(keep);
	expect(rows[1].renote?.id).toBe(nestedMuted);
	await compare({ channelId, limit: 2, untilId: replySuspended }, [quoteNestedMuted, remote], 'viewer');
	await setting('local');
	await compare({ channelId, limit: 100 }, guestAll.filter(noteId => noteId !== remote));
	await setting('none');
	await compare({ channelId, limit: 100 }, []);
	await compare({ channelId, limit: 100 }, viewerAll, 'viewer');
});

test('an empty global cache also expires after 30 minutes; channel results stay live', async () => {
	await compare({}, []);
	const live = await addNote('live');
	await resources.redis.zadd(key(global, 3), 1, live);
	await resources.redis.zadd(key(channel, 3), 1, live);
	vi.setSystemTime(boundary + 30 * 60 * 1000 - 1);
	await compare({}, []);
	await compare({ channelId }, [live]);
	vi.setSystemTime(boundary + 30 * 60 * 1000);
	await compare({}, [live]);
	await resources.redis.del(key(global, 3), key(channel, 3));
	await compare({ channelId }, []);
	await compare({ limit: 1 }, [live]);
	await db().getRepository(MiNote).delete(live);
	await compare({}, []);
});

test.each([false, true])('global Redis failure (partial candidates: %s) returns an error and retries after recovery', async partial => {
	const previous = await addNote('previous window');
	const current = await addNote('current window');
	const sourceIds = partial ? [previous] : [];
	await resources.redis.set(key(global, 3), 'wrong type');
	if (partial) {
		await resources.redis.zadd(key(global, 3, -1), 1, previous);
	} else {
		await resources.redis.set(key(global, 3, -1), 'wrong type');
	}

	expect(await request(sourceServer, '?limit=2')).toMatchObject({ status: 200, cache: 'public, max-age=3600', body: sourceIds });
	for (let attempt = 0; attempt < 2; attempt++) {
		expect(await request(nextServer, '?limit=2')).toMatchObject({
			status: 500, cache: 'private, max-age=0, must-revalidate', body: { error: { code: 'INTERNAL_ERROR' } },
		});
	}

	await resources.redis.del(key(global, 3), key(global, 3, -1));
	await resources.redis.zadd(key(global, 3), 1, current);
	await resources.redis.zadd(key(global, 3, -1), 1, previous);
	expect(await request(sourceServer)).toMatchObject({ status: 200, body: sourceIds });
	const recovered = await request(nextServer);
	expect(recovered).toMatchObject({ status: 200, body: [{ id: current }, { id: previous }] });
	vi.setSystemTime(boundary + 30 * 60 * 1000);
	await compare({}, [current, previous]);
});

test('channel WRONGTYPE and closed transport fail while fixed upstream omits the affected windows', async () => {
	const live = await addNote('healthy window');
	await resources.redis.set(key(channel, 3), 'wrong type');
	await resources.redis.zadd(key(channel, 3, -1), 1, live);
	expect(await request(sourceServer, { channelId })).toMatchObject({ status: 200, body: [live] });
	expect(await request(nextServer, { channelId })).toMatchObject({ status: 500, body: { error: { code: 'INTERNAL_ERROR' } } });
	await resources.redis.del(key(channel, 3));
	await compare({ channelId }, [live]);

	const scope = { kind: 'user', userId: users.owner } as const;
	await resources.redis.set(key(perUser, 7, -1), 'wrong type');
	await resources.redis.zadd(key(perUser, 7), 1, live);
	const sourceRanking = createFeaturedSourceRanking(resources.redis);
	const ranking = createFeaturedRanking(resources.redis, Date.now);
	expect(await sourceRanking.getPerUserNotesRanking(scope.userId, 50)).toEqual([live]);
	await expect(ranking.read(scope, 50)).rejects.toMatchObject({ code: 'NOTE_FEATURED_RANKING_READ_FAILED' });
	await resources.redis.del(key(perUser, 7, -1));
	expect(await ranking.read(scope, 50)).toEqual([live]);

	const disconnected = resources.redis.duplicate({ lazyConnect: true });
	await disconnected.connect();
	const ended = once(disconnected, 'end');
	disconnected.disconnect();
	await ended;
	const servers = [
		await listen(createFeaturedSourceApp(db(), disconnected, meta).fetch),
		await listen(createBackendHttpApp({ ...resources, redis: disconnected }, database.config).fetch),
	];
	try {
		expect(await request(servers[0], { channelId })).toMatchObject({ status: 200, body: [] });
		expect(await request(servers[1], { channelId })).toMatchObject({ status: 500, body: { error: { code: 'INTERNAL_ERROR' } } });
	} finally {
		await Promise.all(servers.map(close));
	}
});

test('normal Renote HTTP producer populates global/channel results and the per-user reader', async () => {
	vi.spyOn(Math, 'random').mockReturnValue(0.1);
	const original = await addNote('global original');
	const inChannel = await addNote('channel original', 'owner', { channelId });
	for (const [originalId, destination] of [[original, undefined], [inChannel, channelId]] as const) {
		expect(await request(nextServer, { renoteId: originalId, channelId: destination, localOnly: true }, token('viewer'), '/api/notes/create'))
			.toMatchObject({ status: 200 });
		await resources.notePostSave.idle();
	}
	await compare({}, [original]);
	await compare({ channelId }, [inChannel]);
	const scope = { kind: 'user', userId: users.owner } as const;
	const source = createFeaturedSourceRanking(resources.redis);
	expect(await source.getPerUserNotesRanking(scope.userId, 50)).toEqual([original]);
	expect(await createFeaturedRanking(resources.redis, Date.now).read(scope, 50)).toEqual([original]);
	expect(await resources.redis.zscore(key(global, 3), original)).toBe('5');
	expect(await resources.redis.zscore(key(channel, 3), inChannel)).toBe('5');
	expect(await resources.redis.zscore(key(perUser, 7), original)).toBe('5');
	expect(await resources.timelinesRedis.exists(key(global, 3), key(channel, 3), key(perUser, 7))).toBe(0);
});
