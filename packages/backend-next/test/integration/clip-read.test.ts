/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createServer } from 'node:http';
import { once } from 'node:events';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiAccessToken, MiBlocking, MiClip, MiClipFavorite, MiClipNote, MiFollowing, MiMeta, MiMuting, MiNote, MiRenoteMuting, MiRole, MiRoleAssignment, MiUser, MiUserProfile } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { InputInvalid } from '../../src/modules/access/public.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createClipReadSource } from '../helpers/clip-read-source.js';
import { createTestDatabase } from '../helpers/database.js';
import { createTestLogger } from '../helpers/logger.js';
import type { ClipReadEndpoint } from '../helpers/clip-read-source.js';

const codec = createIdCodec('aidx');
const epoch = Date.UTC(2026, 0, 20);
const uid = () => codec.newId(epoch);
const users = { owner: uid(), viewer: uid(), stranger: uid(), muted: uid(), blocker: uid(), suspended: uid(), remote: uid(), blockedHost: uid(), mutedHost: uid() };
type User = keyof typeof users;
const token = (user: User) => `cr-${user}`.padEnd(16, '0');
const clipDates = { first: epoch + 1000, second: epoch + 2000, last: epoch + 3000 };
const clips = { public: codec.newId(clipDates.first), private: codec.newId(clipDates.second), empty: codec.newId(clipDates.last), other: uid() };
const noteIds: Record<string, string> = {};
const noteDates: Record<string, number> = {};
const missing = uid();
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let nextServer: Awaited<ReturnType<typeof listenHttp>>;
let sourceServer: ReturnType<typeof createServer>;
let sourceMeta: MiMeta;
const manager = () => resources.dataSource.manager;

async function setVisitor(ugcVisibilityForVisitor: MiMeta['ugcVisibilityForVisitor']) {
	await manager().getRepository(MiMeta).update(sourceMeta.id, { ugcVisibilityForVisitor });
	Object.assign(sourceMeta, await resources.meta.fetch(true));
}

async function note(name: string, author: User, extra: Partial<MiNote> = {}, inClips: readonly (keyof typeof clips)[] = ['public']) {
	const date = epoch + (Object.keys(noteIds).length + 1) * 60000;
	const id = codec.newId(date);
	noteIds[name] = id;
	noteDates[name] = date;
	const notes = manager().getRepository(MiNote);
	const user = await manager().getRepository(MiUser).findOneByOrFail({ id: users[author] });
	const reply = extra.replyId ? await notes.findOneByOrFail({ id: extra.replyId }) : null;
	const renote = extra.renoteId ? await notes.findOneByOrFail({ id: extra.renoteId }) : null;
	await notes.insert({
		id, userId: user.id, userHost: user.host, visibility: 'public', text: name,
		replyUserId: reply?.userId, replyUserHost: reply?.userHost, renoteUserId: renote?.userId, renoteUserHost: renote?.userHost, ...extra,
	});
	if (inClips.length > 0) {
		await manager().getRepository(MiClipNote).insert(inClips.map(clip => ({ id: uid(), clipId: clips[clip], noteId: id })));
	}
}

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createTestLogger('clip-read', () => {}));
	const db = manager();
	for (const [name, id] of Object.entries(users)) {
		const hosts: Partial<Record<string, string>> = { remote: 'remote.test', blockedHost: 'sub.blocked.test', mutedHost: 'muted.test' };
		await db.getRepository(MiUser).insert({ id, host: hosts[name] ?? null, username: name, usernameLower: name.toLowerCase(), token: token(name as User), isSuspended: name === 'suspended' });
		await db.getRepository(MiUserProfile).insert({ userId: id, mutedInstances: name === 'viewer' ? ['muted.test'] : [] });
	}
	await db.getRepository(MiClip).insert([
		{ id: clips.public, name: 'Public', description: 'a description', isPublic: true, userId: users.owner, lastClippedAt: new Date(epoch + 5000) },
		{ id: clips.private, name: 'Private', isPublic: false, userId: users.owner },
		{ id: clips.empty, name: 'Empty', isPublic: true, userId: users.owner },
		{ id: clips.other, name: 'Other', isPublic: true, userId: users.viewer },
	]);
	await db.getRepository(MiClipFavorite).insert([
		{ id: uid(), clipId: clips.public, userId: users.viewer },
		{ id: uid(), clipId: clips.private, userId: users.viewer },
		{ id: uid(), clipId: clips.private, userId: users.owner },
	]);
	await db.getRepository(MiAccessToken).insert([
		{ id: uid(), userId: users.owner, token: 'scope-account', hash: 'scope-account', permission: ['read:account'] },
		{ id: uid(), userId: users.viewer, token: 'scope-favorites', hash: 'scope-favorites', permission: ['read:clip-favorite'] },
	]);
	await db.getRepository(MiFollowing).insert({ id: uid(), followerId: users.viewer, followeeId: users.owner });
	await db.getRepository(MiMuting).insert({ id: uid(), muterId: users.viewer, muteeId: users.muted });
	await db.getRepository(MiBlocking).insert([
		{ id: uid(), blockerId: users.blocker, blockeeId: users.viewer },
		{ id: uid(), blockerId: users.viewer, blockeeId: users.stranger },
	]);
	await db.getRepository(MiRenoteMuting).insert({ id: uid(), muterId: users.viewer, muteeId: users.owner });
	sourceMeta = { ...await resources.meta.fetch() };
	await db.getRepository(MiMeta).update(sourceMeta.id, { blockedHosts: ['blocked.test'], enableReactionsBuffering: false });
	await setVisitor('all');

	await note('anchor', 'owner', { reactions: { '👍': 1 }, reactionAndUserPairCache: [`${users.viewer}/👍`] }, ['public', 'private', 'other']);
	await note('home', 'owner', { visibility: 'home', text: 'FIRST only' });
	await note('followers', 'owner', { visibility: 'followers', text: 'second only' });
	await note('hidden', 'owner', { visibility: 'specified', text: 'never guest-visible' }, ['public', 'private']);
	await note('specified-viewer', 'owner', { visibility: 'specified', visibleUserIds: [users.viewer] });
	await note('mention', 'stranger', { visibility: 'followers', mentions: [users.viewer] });
	await note('viewer', 'viewer', { visibility: 'specified' });
	await note('follower-reply', 'stranger', { visibility: 'followers', replyId: noteIds.viewer });
	await note('muted', 'muted');
	await note('blocker', 'blocker');
	await note('suspended', 'suspended');
	await note('remote', 'remote');
	await note('blocked-host', 'blockedHost');
	await note('muted-host', 'mutedHost');
	await note('stranger', 'stranger');
	await note('reply-muted', 'owner', { replyId: noteIds.muted });
	await note('reply-suspended', 'owner', { replyId: noteIds.suspended });
	await note('quote-reply-muted', 'owner', { renoteId: noteIds['reply-muted'] });
	await note('quote-blocker', 'owner', { renoteId: noteIds.blocker });
	await note('quote-suspended', 'owner', { renoteId: noteIds.suspended });
	await note('quote-reply-suspended', 'owner', { renoteId: noteIds['reply-suspended'] });
	await note('quote-reply-blocked-host', 'owner', { replyId: noteIds['blocked-host'] });
	await note('quote-nested-blocked-host', 'owner', { renoteId: noteIds['quote-reply-blocked-host'] });
	await note('renote-unmuted', 'owner', { renoteId: noteIds.anchor, text: null });
	await note('cw', 'owner', { text: null, cw: 'SECOND %_\\ literal' });
	await note('wildcards-lookalike', 'owner', { text: 'SECOND XYa literal' });
	await note('tab', 'owner', { text: 'FIRST\tSECOND' });
	await note('unclipped', 'owner', {}, []);
	await note('deleted', 'owner');
	await db.getRepository(MiNote).delete(noteIds.deleted);

	const source = createClipReadSource(db, sourceMeta, codec);
	sourceServer = createServer(async (req, res) => {
		const chunks = [];
		for await (const chunk of req) {
			chunks.push(chunk);
		}
		const input = JSON.parse(Buffer.concat(chunks).toString());
		const viewer = typeof req.headers['x-fixture-viewer'] === 'string' ? req.headers['x-fixture-viewer'] : null;
		try {
			const result = await source[req.url!.slice('/api/'.length) as ClipReadEndpoint].handle(input, viewer);
			res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
		} catch (error) {
			const detail = error instanceof InputInvalid ? { code: 'INVALID_PARAM' } : error;
			res.writeHead(detail && typeof detail === 'object' && 'code' in detail ? 400 : 500, { 'content-type': 'application/json' })
				.end(JSON.stringify({ error: detail instanceof Error ? Object.assign({ message: detail.message }, detail) : detail }));
		}
	}).listen(0, '127.0.0.1');
	await once(sourceServer, 'listening');
	app = createBackendHttpApp(resources, database.config);
	nextServer = await listenHttp(app, { port: 0 });
});

afterAll(async () => {
	try {
		if (sourceServer) {
			await new Promise<void>((resolve, reject) => sourceServer.close(error => error ? reject(error) : resolve()));
		}
		if (nextServer) {
			await closeHttp(nextServer);
			await drainHttpAppWork(app);
		}
	} finally {
		await resources?.close();
		await database?.close();
	}
});

async function request(server: { address(): unknown }, endpoint: ClipReadEndpoint | 'notes/children', input: object, headers: Record<string, string> = {}, method = 'POST') {
	const { port } = server.address() as { port: number };
	const response = await fetch(`http://127.0.0.1:${port}/api/${endpoint}`, {
		method, headers: { 'content-type': 'application/json', ...headers }, ...(method === 'POST' ? { body: JSON.stringify(input) } : {}),
	});
	const body = (response.headers.get('content-type') ?? '').startsWith('application/json') ? await response.json() : null;
	return { status: response.status, body };
}

type Row = { id: string; user: { id: string; badgeRoles?: { name: string }[] }; text?: string | null; cw?: string | null; renote?: Row; reply?: Row; myReaction?: string };
const authorization = (user?: User): Record<string, string> => user ? { authorization: `Bearer ${token(user)}` } : {};

async function compare(endpoint: ClipReadEndpoint, input: object, user?: User, expectedStatus = 200) {
	const [fixed, next] = await Promise.all([
		request(sourceServer, endpoint, input, user ? { 'x-fixture-viewer': users[user] } : {}),
		request(nextServer, endpoint, input, authorization(user)),
	]);
	expect(fixed.status, JSON.stringify(fixed.body)).toBe(expectedStatus);
	expect(next.status, JSON.stringify(next.body)).toBe(fixed.status);
	if (expectedStatus === 200) {
		const rows = next.body as Row[];
		const actual = endpoint === 'clips/notes' ? rows.map(row => row.id) : rows.map(row => ({ ...row, user: { id: row.user.id } }));
		// These two source queries specify no order.
		const unordered = endpoint === 'clips/my-favorites' || endpoint === 'notes/clips';
		expect(unordered ? (actual as Row[]).sort((a, b) => a.id.localeCompare(b.id)) : actual)
			.toEqual(unordered ? (fixed.body as Row[]).sort((a, b) => a.id.localeCompare(b.id)) : fixed.body);
		return rows;
	}
	expect(next.body.error).toMatchObject(fixed.body.error);
	return [];
}

test('clips/list includes private owned clips and paginates by exclusive ID and date', async () => {
	expect((await compare('clips/list', {}, 'owner')).map(row => row.id)).toEqual([clips.empty, clips.private, clips.public]);
	await compare('clips/list', { limit: 1 }, 'owner');
	expect((await compare('clips/list', { sinceId: clips.public, untilDate: clipDates.first }, 'owner')).map(row => row.id)).toEqual([clips.private, clips.empty]);
	await compare('clips/list', { sinceId: clips.public, untilId: clips.empty }, 'owner');
	await compare('clips/list', { sinceDate: clipDates.first + 1, untilDate: clipDates.last - 1 }, 'owner');
	await compare('clips/list', { untilId: clips.private }, 'owner');
	await compare('clips/list', {}, 'stranger');
});

test('users/clips omits private clips for the owner, another user and a guest', async () => {
	for (const user of [undefined, 'owner', 'viewer'] as const) {
		expect((await compare('users/clips', { userId: users.owner }, user)).map(row => row.id)).toEqual([clips.empty, clips.public]);
		await compare('users/clips', { userId: users.owner, limit: 1, sinceDate: clipDates.first + 1 }, user);
	}
	expect(await compare('users/clips', { userId: missing })).toEqual([]);
});

test('clips/my-favorites retains previously favorited clips that are now private', async () => {
	expect((await compare('clips/my-favorites', { limit: 1 }, 'viewer')).map(row => row.id).sort()).toEqual([clips.public, clips.private].sort());
	await compare('clips/my-favorites', {}, 'owner');
	expect(await compare('clips/my-favorites', {}, 'stranger')).toEqual([]);
});

test('notes/clips only packs public clips, checks note existence and has no Note visibility gate', async () => {
	for (const user of [undefined, 'owner', 'viewer'] as const) {
		expect((await compare('notes/clips', { noteId: noteIds.anchor }, user)).map(row => row.id).sort()).toEqual([clips.public, clips.other].sort());
		expect((await compare('notes/clips', { noteId: noteIds.hidden }, user)).map(row => row.id)).toEqual([clips.public]);
	}
	await compare('notes/clips', { noteId: noteIds.deleted }, undefined, 400);
	await compare('notes/clips', { noteId: missing }, 'owner', 400);
	expect(await compare('notes/clips', { noteId: noteIds.unclipped })).toEqual([]);
});

test('clips/notes gates private clips and returns source errors and empty arrays', async () => {
	for (const user of [undefined, 'viewer'] as const) {
		await compare('clips/notes', { clipId: clips.private }, user, 400);
		await compare('clips/notes', { clipId: missing }, user, 400);
	}
	await compare('clips/notes', { clipId: clips.private }, 'owner');
	expect(await compare('clips/notes', { clipId: clips.empty })).toEqual([]);
});

test('clips/notes applies visibility, host blocking and viewer mutes and blocks before pagination', async () => {
	const input = { clipId: clips.public, limit: 100 };
	const guest = (await compare('clips/notes', input)).map(row => row.id);
	expect(guest).toContain(noteIds.home);
	expect(guest).not.toContain(noteIds.followers);
	expect(guest).not.toContain(noteIds['specified-viewer']);
	expect(guest).not.toContain(noteIds['blocked-host']);
	expect(guest).not.toContain(noteIds['quote-reply-blocked-host']);
	expect(guest).toContain(noteIds['quote-nested-blocked-host']);
	expect(guest).toContain(noteIds.suspended);
	expect(guest).not.toContain(noteIds.deleted);

	const rows = await compare('clips/notes', input, 'viewer');
	const viewer = rows.map(row => row.id);
	for (const name of ['followers', 'specified-viewer', 'viewer', 'mention', 'follower-reply', 'stranger', 'renote-unmuted', 'suspended', 'reply-suspended', 'quote-suspended', 'quote-reply-suspended']) {
		expect(viewer).toContain(noteIds[name]);
	}
	for (const name of ['hidden', 'muted', 'muted-host', 'blocker', 'quote-blocker', 'reply-muted', 'quote-reply-muted']) {
		expect(viewer).not.toContain(noteIds[name]);
	}
	expect(rows.find(row => row.id === noteIds['reply-suspended'])?.reply?.id).toBe(noteIds.suspended);
	expect(rows.find(row => row.id === noteIds['renote-unmuted'])?.renote).toMatchObject({ id: noteIds.anchor, myReaction: '👍' });
	for (const bounds of [
		{}, { sinceId: noteIds.anchor, limit: 1 }, { untilId: noteIds.suspended, limit: 3 },
		{ sinceId: noteIds.anchor, untilId: noteIds.suspended, limit: 3 },
		{ sinceDate: noteDates.home + 10, untilDate: noteDates.suspended - 10 },
		{ sinceDate: noteDates.home + 10 }, { untilDate: noteDates.suspended - 10 },
		{ sinceId: noteIds.anchor, untilDate: noteDates.anchor - 10, limit: 3 },
	]) {
		await compare('clips/notes', { clipId: clips.public, ...bounds }, 'viewer');
	}
});

test('clips/notes guest UGC uses the source behavior in local and none modes', async () => {
	try {
		await setVisitor('local');
		expect((await compare('clips/notes', { clipId: clips.public, limit: 100 })).map(row => row.id)).toContain(noteIds.remote);
		await setVisitor('none');
		expect(await compare('clips/notes', { clipId: clips.public })).toEqual([]);
		await compare('clips/notes', { clipId: missing }, undefined, 400);
		expect((await compare('notes/clips', { noteId: noteIds.hidden })).map(row => row.id)).toEqual([clips.public]);
	} finally {
		await setVisitor('all');
	}
});

test('clips/notes matches text and CW search including repeated spaces, wildcards, tabs and the last word', async () => {
	const search = async (search: string | null) => (await compare('clips/notes', { clipId: clips.public, limit: 100, search }, 'owner')).map(row => row.id);
	expect(await search('first SECOND')).toContain(noteIds.followers);
	expect(await search(' first   second ')).not.toContain(noteIds.home);
	expect(await search('FIRST\tSECOND')).toEqual([noteIds.tab]);
	expect(await search('%_\\')).toEqual([noteIds.cw]);
	expect(await search('   ')).not.toContain(noteIds['renote-unmuted']);
	expect(await search(null)).toContain(noteIds['renote-unmuted']);
	expect(await search('unfindable')).toEqual([]);
});

test('required credentials and endpoint-specific scopes are enforced at the normal HTTP routes', async () => {
	for (const endpoint of ['clips/list', 'clips/my-favorites'] as const) {
		expect(await request(nextServer, endpoint, {})).toMatchObject({ status: 401, body: { error: { code: 'CREDENTIAL_REQUIRED' } } });
		expect(await request(nextServer, endpoint, {}, authorization('suspended'))).toMatchObject({ status: 403, body: { error: { code: 'YOUR_ACCOUNT_SUSPENDED' } } });
	}
	for (const [endpoint, accepted, rejected, input] of [
		['clips/list', 'scope-account', 'scope-favorites', {}],
		['clips/my-favorites', 'scope-favorites', 'scope-account', {}],
		['clips/notes', 'scope-account', 'scope-favorites', { clipId: clips.public }],
	] as const) {
		expect((await request(nextServer, endpoint, input, { authorization: `Bearer ${accepted}` })).status).toBe(200);
		expect(await request(nextServer, endpoint, input, { authorization: `Bearer ${rejected}` })).toMatchObject({ status: 403, body: { error: { code: 'PERMISSION_DENIED' } } });
	}
	expect((await request(nextServer, 'notes/clips', { noteId: noteIds.anchor }, { authorization: 'Bearer scope-favorites' })).status).toBe(200);
	expect((await request(nextServer, 'users/clips', { userId: users.owner }, { authorization: 'Bearer scope-favorites' })).status).toBe(200);
	expect((await request(nextServer, 'clips/notes', { clipId: clips.public }, authorization('suspended'))).status).toBe(200);
	expect((await request(nextServer, 'clips/notes', { clipId: clips.public }, {}, 'GET')).status).toBe(405);
});

test('invalid pagination, IDs and search inputs use the public validation error', async () => {
	await compare('clips/list', { limit: 101 }, 'owner', 400);
	await compare('users/clips', { userId: users.owner, limit: 0 }, undefined, 400);
	await compare('users/clips', { userId: '-' }, undefined, 400);
	await compare('notes/clips', {}, undefined, 400);
	await compare('clips/notes', { clipId: clips.public, search: '' }, undefined, 400);
	await compare('clips/notes', { clipId: clips.public, search: 'a'.repeat(101) }, undefined, 400);
	await compare('clips/notes', { clipId: clips.public, untilDate: '0' }, undefined, 400);
});

test('the shared note filter still excludes suspended authors for related notes', async () => {
	const response = await request(nextServer, 'notes/children', { noteId: noteIds.suspended, limit: 100 });
	expect(response.status).toBe(200);
	expect((response.body as Row[]).map(row => row.id)).not.toContain(noteIds['reply-suspended']);
	expect((await compare('clips/notes', { clipId: clips.public, limit: 100 })).map(row => row.id)).toContain(noteIds['reply-suspended']);
});

test('Clip list UserLite forwards the viewer for private moderator badges', async () => {
	const db = manager();
	const badge = uid();
	const mod = uid();
	await db.getRepository(MiRole).insert([
		{ id: badge, updatedAt: new Date(epoch), lastUsedAt: new Date(epoch), name: 'Owner badge', description: '', asBadge: true, isPublic: false, displayOrder: 1 },
		{ id: mod, updatedAt: new Date(epoch), lastUsedAt: new Date(epoch), name: 'Moderator', description: '', isModerator: true },
	]);
	await db.getRepository(MiRoleAssignment).insert([
		{ id: uid(), userId: users.owner, roleId: badge },
		{ id: uid(), userId: users.viewer, roleId: mod },
	]);
	const guest = await compare('users/clips', { userId: users.owner });
	const viewer = await compare('users/clips', { userId: users.owner }, 'viewer');
	expect(guest[0].user.badgeRoles).toEqual([]);
	expect(viewer[0].user.badgeRoles).toEqual([{ name: 'Owner badge', iconUrl: null, displayOrder: 1 }]);
});

test('favorite results span multiple material batches and remove deleted Clip references', async () => {
	const db = manager();
	const ids = Array.from({ length: 101 }, uid);
	await db.getRepository(MiClip).insert(ids.map(id => ({ id, userId: users.owner, name: 'Additional favorite', isPublic: true })));
	await db.getRepository(MiClipFavorite).insert(ids.map(clipId => ({ id: uid(), userId: users.stranger, clipId })));
	await db.getRepository(MiClipNote).insert({ id: uid(), clipId: ids[0], noteId: noteIds.unclipped });
	expect(await compare('clips/my-favorites', {}, 'stranger')).toHaveLength(101);
	await db.getRepository(MiClip).delete(ids[0]);
	expect(await compare('clips/my-favorites', {}, 'stranger')).toHaveLength(100);
	expect(await compare('notes/clips', { noteId: noteIds.unclipped })).toEqual([]);
	await compare('clips/notes', { clipId: ids[0] }, 'owner', 400);
});
