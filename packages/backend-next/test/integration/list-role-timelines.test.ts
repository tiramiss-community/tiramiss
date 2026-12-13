/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { MiAccessToken, MiBlocking, MiChannel, MiChannelMuting, MiFollowing, MiMeta, MiMuting, MiNote, MiNoteReaction, MiRenoteMuting, MiRole, MiRoleAssignment, MiUser, MiUserList, MiUserListMembership, MiUserProfile } from 'backend-upstream/entities';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { createTestDatabase } from '../helpers/database.js';
import { createTestLogger } from '../helpers/logger.js';
import { createListRoleTimelineSource } from '../helpers/list-role-timelines-source.js';
import type { TimelineNoteView } from '../helpers/list-role-timelines-source.js';

const codec = createIdCodec('aidx');
const base = Date.UTC(2026, 0, 20);
const id = () => codec.newId(base);
const users = { viewer: id(), author: id(), other: id(), muted: id(), blocker: id(), suspended: id(), remote: id() };
type User = keyof typeof users;
type Timeline = 'list' | 'role';
const token = (name: User) => `lr${users[name].slice(2)}`;
const paths = { list: 'notes/user-list-timeline', role: 'roles/notes' };
const listId = id();
const foreignListId = id();
const roleId = id();
const hiddenRoleId = id();
const privateRoleId = id();
const channelId = id();
const listKey = `list:userListTimeline:${listId}`;
const filesKey = `list:userListTimelineWithFiles:${listId}`;
const roleKey = `list:roleTimeline:${roleId}`;

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let server: ReturnType<typeof serve>;
const db = () => resources.dataSource.manager;
const notes: Record<string, MiNote> = {};
let sequence = 0;

async function addNote(name: string, user: User = 'author', extra: Partial<MiNote> = {}) {
	const author = await db().getRepository(MiUser).findOneByOrFail({ id: users[user] });
	const reply = Object.values(notes).find(row => row.id === extra.replyId);
	const renote = Object.values(notes).find(row => row.id === extra.renoteId);
	const row = db().getRepository(MiNote).create({
		id: codec.newId(base + ++sequence * 60000), userId: author.id, userHost: author.host, visibility: 'public', text: name,
		replyUserId: reply?.userId, replyUserHost: reply?.userHost,
		renoteUserId: renote?.userId, renoteUserHost: renote?.userHost, renoteChannelId: renote?.channelId,
		...extra,
	});
	await db().getRepository(MiNote).insert(row);
	notes[name] = row;
}

const ids = (...names: string[]) => names.map(name => notes[name].id);

async function set(key: string, ...candidates: string[]) {
	await resources.timelinesRedis.del(key);
	if (candidates.length > 0) {
		await resources.timelinesRedis.rpush(key, ...candidates);
	}
}

async function settings(values: Partial<MiMeta>) {
	await db().getRepository(MiMeta).update((await resources.meta.fetch()).id, values);
	await resources.meta.fetch(true);
}

async function request(path: string, input: object, credential?: string) {
	const { port } = server.address() as { port: number };
	const response = await fetch(`http://127.0.0.1:${port}/api/${path}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', ...(credential ? { Authorization: `Bearer ${credential}` } : {}) },
		body: JSON.stringify(input),
	});
	return { status: response.status, body: await response.json() };
}

async function compare(timeline: Timeline, input: object, expected: string[], credential = token('viewer')) {
	const params = { ...(timeline === 'list' ? { listId } : { roleId }), ...input };
	const source = createListRoleTimelineSource(db(), resources.timelinesRedis, codec, await resources.meta.fetch(), resources.reactionsRedis);
	const observed = await source[timeline].handle(params, users.viewer);
	const result = await request(paths[timeline], params, credential);
	expect(result.status, JSON.stringify(result.body)).toBe(200);
	const projection = ({ id, text, isHidden, myReaction, reply, renote }: TimelineNoteView) => ({
		id, text, isHidden, myReaction, replyId: reply?.id,
		renote: renote && { id: renote.id, text: renote.text, isHidden: renote.isHidden, myReaction: renote.myReaction },
	});
	expect(observed.map(row => row.id)).toEqual(expected);
	expect((result.body as TimelineNoteView[]).map(projection)).toEqual(observed.map(projection));
	return result.body as TimelineNoteView[];
}

async function rejectMissing(timeline: Timeline, params: object, code: string, errorId: string) {
	const source = createListRoleTimelineSource(db(), resources.timelinesRedis, codec, await resources.meta.fetch(), resources.reactionsRedis);
	await expect(source[timeline].handle(params, users.viewer)).rejects.toMatchObject({ code, id: errorId });
	const result = await request(paths[timeline], params, token('viewer'));
	expect(result).toMatchObject({ status: 400, body: { error: { code, id: errorId } } });
}

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	const prefix = `${database.config.redis.prefix}-list-role-tl`;
	database.config.redisForTimelines = { ...database.config.redis, db: 6, prefix, keyPrefix: `${prefix}:` };
	resources = await connectResources(database.config, createTestLogger('list-role-timelines', () => {}));
	server = serve({ fetch: createBackendHttpApp(resources, database.config).fetch, hostname: '127.0.0.1', port: 0 });
	await once(server, 'listening');
	for (const name of Object.keys(users) as User[]) {
		await db().getRepository(MiUser).insert({
			id: users[name], username: name, usernameLower: name, token: token(name), host: name === 'remote' ? 'remote.test' : null, isSuspended: name === 'suspended',
		});
		await db().getRepository(MiUserProfile).insert({ userId: users[name] });
	}
	await db().getRepository(MiAccessToken).insert([
		{ id: id(), userId: users.viewer, token: 'list-role-read-token', hash: 'list-role-read-hash', permission: ['read:account'] },
		{ id: id(), userId: users.viewer, token: 'list-role-write-token', hash: 'list-role-write-hash', permission: ['write:account'] },
	]);
	await db().getRepository(MiUserList).insert([
		{ id: listId, userId: users.viewer, name: 'Viewer list' },
		{ id: foreignListId, userId: users.other, name: 'Other list', isPublic: true },
	]);
	await db().getRepository(MiUserListMembership).insert([
		{ id: id(), userListId: listId, userListUserId: users.viewer, userId: users.author },
		{ id: id(), userListId: listId, userListUserId: users.viewer, userId: users.viewer },
	]);
	await db().getRepository(MiRole).insert([
		{ id: roleId, name: 'Public', description: '', updatedAt: new Date(), lastUsedAt: new Date(), isPublic: true, isExplorable: true },
		{ id: hiddenRoleId, name: 'Hidden', description: '', updatedAt: new Date(), lastUsedAt: new Date(), isPublic: true, isExplorable: false },
		{ id: privateRoleId, name: 'Private', description: '', updatedAt: new Date(), lastUsedAt: new Date(), isPublic: false, isExplorable: true },
	]);
	await db().getRepository(MiRoleAssignment).insert({ id: id(), roleId, userId: users.author });
	await db().getRepository(MiMuting).insert({ id: id(), muterId: users.viewer, muteeId: users.muted });
	await db().getRepository(MiBlocking).insert({ id: id(), blockerId: users.blocker, blockeeId: users.viewer });
	await db().getRepository(MiChannel).insert({ id: channelId, userId: users.author, name: 'Muted channel' });
	await db().getRepository(MiChannelMuting).insert({ id: id(), userId: users.viewer, channelId });
	await addNote('old');
	await addNote('viewer', 'viewer');
	await addNote('other', 'other');
	await addNote('selfReply', 'author', { replyId: notes.old.id });
	await addNote('replyToViewer', 'author', { replyId: notes.viewer.id });
	await addNote('replyToOther', 'author', { replyId: notes.other.id });
	await addNote('home', 'author', { visibility: 'home' });
	await addNote('followers', 'author', { visibility: 'followers' });
	await addNote('specified', 'author', { visibility: 'specified', visibleUserIds: [users.other] });
	await addNote('specifiedViewer', 'author', { visibility: 'specified', visibleUserIds: [users.viewer] });
	await addNote('channel', 'author', { channelId });
	await addNote('quoteChannel', 'author', { renoteId: notes.channel.id });
	await addNote('renoteViewer', 'author', { renoteId: notes.viewer.id, text: null });
	await addNote('remote', 'remote');
	await addNote('renoteRemote', 'author', { renoteId: notes.remote.id, text: null });
	await addNote('renoteSelf', 'viewer', { renoteId: notes.old.id, text: null });
	await addNote('fileQuote', 'author', { renoteId: notes.viewer.id, text: null, fileIds: [id()] });
	await addNote('muted', 'muted');
	await addNote('blocker', 'blocker');
	await addNote('suspended', 'suspended');
	await addNote('quoteSpecified', 'author', { renoteId: notes.specified.id });
	await addNote('latest');
});

beforeEach(async () => {
	await settings({ enableFanoutTimeline: false, enableFanoutTimelineDbFallback: false, blockedHosts: [] });
	await set(listKey);
	await set(filesKey);
	await set(roleKey);
});

afterAll(async () => {
	if (server) {
		await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
	}
	await resources?.close();
	await database?.close();
});

test('both routes require read:account credentials and choose authorization before input validation', async () => {
	for (const [name, key] of [['list', 'listId'], ['role', 'roleId']] as const) {
		for (const [credential, code] of [[undefined, 'CREDENTIAL_REQUIRED'], ['unrecognized-auth-token', 'AUTHENTICATION_FAILED'],
			['list-role-write-token', 'PERMISSION_DENIED'], [token('suspended'), 'YOUR_ACCOUNT_SUSPENDED']] as const) {
			expect((await request(paths[name], { [key]: '' }, credential)).body).toMatchObject({ error: { code } });
		}
		for (const input of [{}, { [key]: '' }, { [key]: name === 'list' ? listId : roleId, limit: 101 }]) {
			expect((await request(paths[name], input, token('viewer'))).body).toMatchObject({ error: { code: 'INVALID_PARAM' } });
		}
	}
	await compare('role', {}, [], 'list-role-read-token');
	await compare('list', { limit: 1 }, ids('latest'), 'list-role-read-token');
});

test('list ownership applies to public lists and Role privacy precedes Redis reads', async () => {
	for (const list of [foreignListId, id()]) {
		await rejectMissing('list', { listId: list }, 'NO_SUCH_LIST', '8fb1fbd5-e476-4c37-9fb0-43d55b63a2ff');
	}
	for (const role of [privateRoleId, id()]) {
		await rejectMissing('role', { roleId: role }, 'NO_SUCH_ROLE', 'eb70323a-df61-4dd4-ad90-89c83c7cf26e');
	}
	const key = `list:roleTimeline:${hiddenRoleId}`;
	await resources.timelinesRedis.set(key, 'wrong type');
	try {
		await compare('role', { roleId: hiddenRoleId }, []);
	} finally {
		await resources.timelinesRedis.del(key);
	}
});

test('list DB applies membership, replies, visibility and active channel mutes before limiting', async () => {
	const { id: untilId } = notes.channel;
	const expected = ids('specifiedViewer', 'home', 'replyToViewer', 'selfReply', 'viewer', 'old');
	await compare('list', { untilId, limit: 20 }, expected);
	await db().getRepository(MiUserListMembership).update({ userListId: listId, userId: users.author }, { withReplies: true });
	await db().getRepository(MiFollowing).insert({ id: id(), followerId: users.viewer, followeeId: users.author });
	try {
		await compare('list', { untilId, limit: 20 }, ids('specifiedViewer', 'followers', 'home', 'replyToOther', 'replyToViewer', 'selfReply', 'viewer', 'old'));
	} finally {
		await db().getRepository(MiFollowing).delete({ followerId: users.viewer, followeeId: users.author });
		await db().getRepository(MiUserListMembership).update({ userListId: listId, userId: users.author }, { withReplies: false });
	}
});

test('list DB Renote options keep file quotes and use live mutes', async () => {
	const input = { sinceId: notes.quoteChannel.id, untilId: notes.quoteSpecified.id, limit: 20 };
	await compare('list', { ...input, includeMyRenotes: false }, ids('fileQuote', 'renoteRemote', 'renoteViewer'));
	await compare('list', { ...input, includeRenotedMyNotes: false }, ids('fileQuote', 'renoteSelf', 'renoteRemote'));
	await compare('list', { ...input, includeLocalRenotes: false }, ids('fileQuote', 'renoteRemote'));
	await compare('list', { ...input, withRenotes: false }, ids('fileQuote'));
	await compare('list', { ...input, withFiles: true }, ids('fileQuote'));
	await db().getRepository(MiRenoteMuting).insert({ id: id(), muterId: users.viewer, muteeId: users.author });
	try {
		await compare('list', input, ids('renoteSelf'));
	} finally {
		await db().getRepository(MiRenoteMuting).delete({ muterId: users.viewer, muteeId: users.author });
	}
});

test('list fanout trusts producer selection, deduplicates, skips missing and packs invisible Notes', async () => {
	await settings({ enableFanoutTimeline: true });
	const missing = codec.newId(base + 30 * 60000);
	await set(listKey, ...ids('old', 'latest', 'latest', 'specified', 'replyToOther', 'quoteChannel', 'suspended', 'muted', 'blocker', 'renoteViewer'), missing);
	await set(filesKey, ...ids('fileQuote'));
	const results = await compare('list', { limit: 10, includeRenotedMyNotes: false }, ids('latest', 'renoteViewer', 'specified', 'replyToOther', 'old'));
	expect(results[2]).toMatchObject({ id: notes.specified.id, text: null, isHidden: true });
	await compare('list', { limit: 10, withRenotes: false }, ids('latest', 'specified', 'replyToOther', 'old'));
	await compare('list', { withFiles: true, withRenotes: false }, ids('fileQuote'));
});

test('list fanout partial, fallback boundaries, and exclusive ID/date cursor order match source', async () => {
	await settings({ enableFanoutTimeline: true, enableFanoutTimelineDbFallback: true });
	await set(listKey, ...ids('latest'));
	await compare('list', { allowPartial: true, limit: 2 }, ids('latest'));
	await compare('list', { limit: 2 }, ids('latest', 'quoteSpecified'));
	await compare('list', { sinceId: notes.old.id, limit: 2 }, ids('viewer', 'selfReply'));
	await set(listKey, ...ids('latest', 'old', 'viewer', 'selfReply'));
	await compare('list', { sinceId: notes.old.id, sinceDate: base, untilDate: base + 5 * 60000, limit: 5 }, ids('replyToViewer', 'selfReply', 'viewer'));
	await set(listKey);
	await compare('list', { limit: 2 }, ids('latest', 'quoteSpecified'));
	await settings({ enableFanoutTimelineDbFallback: false });
	await compare('list', { limit: 2 }, []);
});

test('Role limits Redis IDs before querying, removes duplicates and returns descending newest first', async () => {
	await set(roleKey, ...ids('old', 'home', 'latest', 'latest', 'specified', 'channel', 'quoteChannel', 'suspended', 'muted', 'blocker'), codec.newId(base + 30 * 60000));
	await compare('role', { limit: 1 }, []);
	await compare('role', { limit: 3 }, ids('latest'));
	await compare('role', { limit: 30 }, ids('latest', 'old'));
	await set(roleKey, ...ids('latest', 'old', 'selfReply', 'viewer', 'replyToViewer'));
	await compare('role', { sinceId: notes.old.id, limit: 2 }, ids('selfReply', 'viewer'));
	await compare('role', { sinceDate: base, untilId: notes.latest.id, limit: 4 }, ids('replyToViewer', 'selfReply', 'viewer', 'old'));
});

test('Role cache is independent of ordinary fanout flags and DB fallback', async () => {
	await compare('role', {}, []);
	await settings({ enableFanoutTimeline: false, enableFanoutTimelineDbFallback: true, blockedHosts: ['remote.test'] });
	await set(roleKey, ...ids('quoteSpecified', 'old', 'remote'));
	const rows = await compare('role', {}, ids('quoteSpecified', 'old'));
	expect(rows[0]).toMatchObject({ renote: { id: notes.specified.id, text: null, isHidden: true } });
});

test('timeline packing applies the viewer reaction hints to ordinary and pure Renote rows', async () => {
	for (const name of ['old', 'latest']) {
		await db().getRepository(MiNote).update(notes[name].id, { reactions: { '👍': 1 } });
		await db().getRepository(MiNoteReaction).insert({ id: id(), userId: users.viewer, noteId: notes[name].id, reaction: '👍' });
	}
	await settings({ enableFanoutTimeline: true });
	for (const [timeline, key] of [['list', listKey], ['role', roleKey]] as const) {
		await set(key, ...ids('latest', 'renoteSelf', 'old'));
		const [recent, renote, old] = await compare(timeline, {}, ids('latest', 'renoteSelf', 'old'));
		expect(recent.myReaction).toBe('👍');
		expect(renote.myReaction).toBeUndefined();
		expect(renote.renote?.myReaction).toBe('👍');
		expect(old.myReaction).toBe('👍');
	}
});

test('malformed timeline Redis data fails both readers without fallback', async () => {
	await settings({ enableFanoutTimeline: true, enableFanoutTimelineDbFallback: true });
	const source = createListRoleTimelineSource(db(), resources.timelinesRedis, codec, await resources.meta.fetch(), resources.reactionsRedis);
	for (const [name, key, params] of [['list', listKey, { listId }], ['role', roleKey, { roleId }]] as const) {
		await resources.timelinesRedis.set(key, 'wrong type');
		await expect(source[name].handle(params, users.viewer)).rejects.toBeInstanceOf(Error);
		const result = await request(paths[name], params, token('viewer'));
		expect(result).toMatchObject({ status: 500, body: { error: { code: 'INTERNAL_ERROR' } } });
	}
});

test('normal posting honors the list Meta trim limit and the independent 1000-ID role trim', async () => {
	await settings({ enableFanoutTimeline: true, perUserListTimelineCacheMax: 2 });
	await set(listKey, ...ids('latest', 'old', 'viewer'));
	await set(roleKey, ...Array.from({ length: 1001 }, (_, i) => codec.newId(base + i + 1)));
	const random = vi.spyOn(Math, 'random').mockReturnValue(0);
	try {
		const result = await request('notes/create', { text: 'Read the same producer keys', localOnly: true }, token('author'));
		expect(result.status, JSON.stringify(result.body)).toBe(200);
		await resources.notePostSave.idle();
		const created = result.body.createdNote.id as string;
		expect(await resources.timelinesRedis.lrange(listKey, 0, -1)).toEqual([created, notes.latest.id]);
		expect(await resources.timelinesRedis.llen(roleKey)).toBe(1000);
		await compare('list', { limit: 2 }, [created, notes.latest.id]);
		await compare('role', { limit: 2 }, [created]);
	} finally {
		random.mockRestore();
	}
});
