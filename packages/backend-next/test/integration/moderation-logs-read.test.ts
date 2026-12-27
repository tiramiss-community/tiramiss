/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterAll, beforeAll, expect, test } from 'vitest';
import {
	MiAccessToken, MiMeta, MiModerationLog, MiNote, MiRole, MiRoleAssignment, MiUser, MiUserMemo, MiUserNotePining, MiUserProfile,
} from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { createUserDetailReader } from '../../src/composition/user-detail.js';
import { createModerationLogReader } from '../../src/modules/moderation-logs/public.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createModerationLogStore } from '../../src/platform/database/moderation-log.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { createModerationLogsSource } from '../helpers/moderation-logs-source.js';
import { createPinnedUserDetail } from '../helpers/pinned-user-detail.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import type { Server } from 'node:http';
import type { SourceModerationLogActor } from '../helpers/moderation-logs-source.js';

const time = Date.UTC(2022, 8, 1);
const kind = 'read:admin:show-moderation-log';
const endpoint = 'admin/show-moderation-logs';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let server: Server;
let url: string;
let actors: Awaited<ReturnType<typeof seedRoleHttp>>['actors'];
let source: ReturnType<typeof createModerationLogsSource>;
let reader: ReturnType<typeof createModerationLogReader>;
let logIds: string[];

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('moderation-logs-read', () => {}));
	const db = resources.dataSource;
	const { actors: seededActors, codec } = await seedRoleHttp(db);
	actors = seededActors;
	const id = (offset: number) => codec.newId(time + offset);
	const rootId = actors.root.id;
	const administratorId = actors.administrator.id;
	const ordinaryId = actors.ordinary.id;
	const remoteId = id(20000);
	const remoteUri = 'https://remote.test/users/moved';
	const users = db.getRepository(MiUser);
	const profiles = db.getRepository(MiUserProfile);
	const pins = db.getRepository(MiUserNotePining);
	await db.getRepository(MiAccessToken).insert([
		{ id: id(1), userId: administratorId, token: 'moderation-logs-scope', hash: 'moderation-logs-scope', permission: [kind] },
		{ id: id(2), userId: ordinaryId, token: 'nonadmin-moderation-logs-scope', hash: 'nonadmin-moderation-logs-scope', permission: [kind] },
	]);
	await users.insert({ id: remoteId, username: 'moved', usernameLower: 'moved', host: 'remote.test', uri: remoteUri });
	await users.update(rootId, {
		name: 'Site owner', followersCount: 12, followingCount: 34, movedToUri: remoteUri,
		alsoKnownAs: [remoteUri, 'https://remote.test/users/unknown'],
	});
	await profiles.insert([
		{
			userId: rootId, followersVisibility: 'private', followingVisibility: 'followers', description: 'Root description',
			location: 'Earth', publicReactions: true, fields: [{ name: 'public', value: 'visible' }],
			moderationNote: 'private moderator text', twoFactorEnabled: true, email: 'private@example.test',
		},
		{ userId: administratorId, followersVisibility: 'public', followingVisibility: 'public', description: 'Second actor' },
		{ userId: remoteId, publicReactions: true, description: 'Remote actor' },
	]);
	await db.getRepository(MiUserMemo).insert({ id: id(3), userId: administratorId, targetUserId: rootId, memo: 'private memo' });
	const noteId = id(4);
	await db.getRepository(MiNote).insert({ id: noteId, userId: rootId, text: 'Pinned note', visibility: 'public' });
	await pins.insert({ id: id(5), userId: rootId, noteId });
	const publicRoleId = id(6);
	const privateRoleId = id(7);
	await db.getRepository(MiRole).insert([
		{ id: publicRoleId, name: 'Public badge', description: '', asBadge: true, isPublic: true, updatedAt: new Date(time), lastUsedAt: new Date(time) },
		{ id: privateRoleId, name: 'Private badge', description: '', asBadge: true, updatedAt: new Date(time), lastUsedAt: new Date(time) },
	]);
	await db.getRepository(MiRoleAssignment).insert([
		{ id: id(8), roleId: publicRoleId, userId: rootId },
		{ id: id(9), roleId: privateRoleId, userId: rootId },
	]);
	logIds = Array.from({ length: 14 }, (_, index) => id(index * 1000));
	await db.getRepository(MiModerationLog).save(logIds.map((logId, index) => ({
		id: logId,
		userId: index === 3 ? remoteId : index % 2 ? administratorId : rootId,
		type: index === 2 ? 'suspend' : index === 3 ? '' : index % 2 ? 'updateRole' : 'resumeQueue',
		info: index === 2 ? { context: { message: 'MixedCase with %_\\ marker', list: [null, true, 3] } }
			: index === 4 ? { context: { message: 'mixedcase with ab marker' } }
			: { ordinal: index },
	})));

	const roleRows = await db.getRepository(MiRole).find();
	const assignedRootRoles = roleRows.filter(role => [publicRoleId, privateRoleId].includes(role.id));
	const fetchPerson = (uri: string) => users.findOneBy({ uri });
	const userEntityService = createPinnedUserDetail({
		usersRepository: users, userProfilesRepository: profiles, userNotePiningsRepository: pins,
		config: { url: database.config.url, host: 'example.test' },
		meta: await db.getRepository(MiMeta).findOneByOrFail({ rootUserId: rootId }),
		idService: { parse: (id: string) => ({ date: new Date(codec.createdAtFromId(id)) }) },
		roleService: {
			getUserRoles: async (id: string) => id === rootId ? assignedRootRoles : [],
			getUserBadgeRoles: async (id: string) => id === rootId ? assignedRootRoles : [],
			getUserPolicies: async () => ({ canPublicNote: true, chatAvailability: 'available' }),
		},
		apPersonService: { fetchPerson, resolvePerson: fetchPerson },
		noteEntityService: { packMany: (notes: MiNote[]) => notes.map(note => ({ id: note.id, text: note.text })) },
		customEmojiService: { populateEmojis: () => ({}) },
		federatedInstanceService: { federatedInstanceCache: { fetch: async () => null } },
		isLocalUser: (user: MiUser) => user.host === null,
	});
	source = createModerationLogsSource(db.manager, codec, userEntityService, rootId);
	reader = createModerationLogReader({
		...createModerationLogStore(db.manager),
		users: createUserDetailReader(resources, database.config),
		createdAtFromId: codec.createdAtFromId, idFromDate: codec.newId,
		async authorizationFacts() {
			throw new Error('Unexpected HTTP authorization when packing a log directly');
		},
	});
	server = await listenHttp(createBackendHttpApp(resources, database.config), { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/${endpoint}`;
});

afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	await resources?.close();
	await database?.close();
});

function post(input: object = {}, token: string | null = actors.root.token) {
	return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, i: token }) });
}

function toJson<T>(value: T): T {
	return JSON.parse(JSON.stringify(value));
}

async function compare(input: object, token = actors.root.token, actor: SourceModerationLogActor = { id: actors.root.id }) {
	const expected = await source.call(input, actor);
	const response = await post(input, token);
	expect(response.status).toBe(expected.status);
	const body = await response.json();
	expect(body).toEqual(toJson(expected.body));
	return body;
}

const pages = [
	{ name: 'default limit and descending order', params: () => ({}), indices: [13, 12, 11, 10, 9, 8, 7, 6, 5, 4] },
	{ name: 'since only ascending and exclusive', params: () => ({ sinceId: logIds[3], limit: 2 }), indices: [4, 5] },
	{ name: 'until only descending and exclusive', params: () => ({ untilId: logIds[3], limit: 1 }), indices: [2] },
	{ name: 'both IDs descending and exclusive', params: () => ({ sinceId: logIds[2], untilId: logIds[6] }), indices: [5, 4, 3] },
	{ name: 'conflicting IDs', params: () => ({ sinceId: logIds[6], untilId: logIds[2] }), indices: [] },
	{ name: 'since date only', params: () => ({ sinceDate: time + 1500, limit: 2 }), indices: [2, 3] },
	{ name: 'until date only', params: () => ({ untilDate: time + 3500, limit: 2 }), indices: [3, 2] },
	{ name: 'both dates', params: () => ({ sinceDate: time + 1500, untilDate: time + 3500 }), indices: [3, 2] },
	{ name: 'since ID takes priority over until date', params: () => ({ sinceId: logIds[3], untilDate: time + 500, limit: 2 }), indices: [4, 5] },
	{ name: 'until ID takes priority over since date', params: () => ({ sinceDate: time + 9000, untilId: logIds[3], limit: 2 }), indices: [2, 1] },
	{ name: 'date zero is ignored', params: () => ({ untilDate: 0, limit: 1 }), indices: [13] },
	{ name: 'persisted type outside the appender types', params: () => ({ type: 'suspend' }), indices: [2] },
	{ name: 'empty type is an exact filter', params: () => ({ type: '' }), indices: [3] },
	{ name: 'case-insensitive nested JSON text', params: () => ({ search: 'MIXEDCASE' }), indices: [4, 2] },
	{ name: 'literal LIKE metacharacters in JSON text', params: () => ({ search: '%_\\' }), indices: [2] },
	{ name: 'literal percent alone', params: () => ({ search: '%' }), indices: [2] },
	{ name: 'literal underscore alone', params: () => ({ search: '_' }), indices: [2] },
	{ name: 'case-insensitive JSON key', params: () => ({ search: 'CONTEXT' }), indices: [4, 2] },
	{ name: 'all nullable filters and empty search', params: () => ({ type: null, userId: null, search: '', limit: 2 }), indices: [13, 12] },
	{ name: 'type, actor, JSON and cursor applied before limit', params: () => ({ type: 'resumeQueue', userId: actors.root.id, search: 'ordinal', untilId: logIds[12], limit: 2 }), indices: [10, 8] },
	{ name: 'unknown actor', params: () => ({ userId: 'unknown' }), indices: [] },
] as const;

test.each(pages)('list matches the fixed callback over PostgreSQL for $name', async ({ params, indices }) => {
	const body = await compare(params());
	expect(body.map((row: { id: string }) => row.id)).toEqual(indices.map(index => logIds[index]));
});

test('anonymous UserDetailedNotMe hides private fields even for the root caller or a scoped administrator', async () => {
	const params = { limit: 100 };
	const root = await compare(params);
	const admin = await compare(params, actors.administrator.token, { id: actors.administrator.id, administrator: true });
	const scoped = await compare(params, 'moderation-logs-scope', { id: actors.administrator.id, administrator: true, permissions: [kind] });
	expect(root).toHaveLength(14);
	expect(admin).toEqual(root);
	expect(scoped).toEqual(root);
	const actor = root.find((row: { userId: string }) => row.userId === actors.root.id).user;
	expect(actor).toMatchObject({
		id: actors.root.id, name: 'Site owner', description: 'Root description', followersCount: 0, followingCount: 0,
		memo: null, pinnedNoteIds: [], pinnedNotes: [], roles: [{ name: 'Public badge' }], badgeRoles: [{ name: 'Public badge' }],
	});
	for (const key of ['moderationNote', 'twoFactorEnabled', 'securityKeys', 'isFollowing', 'email']) {
		expect(actor).not.toHaveProperty(key);
	}
	const legacy = root.find((row: { type: string }) => row.type === 'suspend');
	expect(legacy).toMatchObject({
		id: logIds[2], createdAt: new Date(time + 2000).toISOString(),
		info: { context: { message: 'MixedCase with %_\\ marker', list: [null, true, 3] } },
	});
});

test('credential, administrator, suspension and exact delegated scope precede input validation', async () => {
	for (const [token, actor] of [
		[null, null],
		[actors.ordinary.token, { id: actors.ordinary.id }],
		[actors.moderator.token, { id: actors.moderator.id }],
		[actors.expired.token, { id: actors.expired.id }],
		[actors.suspended.token, { id: actors.suspended.id, isSuspended: true, administrator: true }],
		[actors.readScope.token, { id: actors.root.id, permissions: ['read:admin:roles'] }],
		['nonadmin-moderation-logs-scope', { id: actors.ordinary.id, permissions: [kind] }],
	] as const) {
		const input = { limit: 0 };
		const expected = await source.call(input, actor);
		const response = await post(input, token);
		expect(response.status).toBe(expected.status);
		expect(await response.json()).toEqual(expected.body);
	}
	const invalid = await post({ limit: 0 }, actors.invalid.token);
	expect(invalid.status).toBe(401);
	expect((await invalid.json()).error.code).toBe('AUTHENTICATION_FAILED');
	expect((await fetch(url)).status).toBe(405);
});

test.each([
	{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { limit: '10' }, { sinceId: 'bad_id' }, { untilId: null },
	{ sinceDate: '2022' }, { untilDate: 1.5 }, { type: false }, { userId: '_' }, { search: [] }, { search: [], limit: 0 },
])('invalid params match fixed schema %j', async input => {
	await compare(input);
});

test('single pack matches ID lookup, loaded row, provided user, and missing log or user', async () => {
	const row = await resources.dataSource.getRepository(MiModerationLog).findOneByOrFail({ id: logIds[2] });
	const now = Date.now();
	const byId = await reader.pack(row.id, now);
	const loaded = await reader.pack(row, now);
	for (const [actual, expected] of [[byId, await source.pack(row.id)], [loaded, await source.pack(row)]] as const) {
		const { pinnedNotes, ...user } = actual.user;
		expect(toJson({ ...actual, user: { ...user, pinnedNotes: pinnedNotes.map(({ id, text }) => ({ id, text })) } }))
			.toEqual(toJson(expected));
	}
	const packedUser = { ...loaded.user, description: 'prepacked' };
	expect(toJson(await reader.pack(row, now, packedUser))).toEqual(toJson(await source.pack(row, { packedUser })));
	await expect(reader.pack('missing', now)).rejects.toThrow();
	await expect(source.pack('missing')).rejects.toThrow();
	await expect(reader.packMany([{ ...row, userId: 'missing' }], now)).rejects.toThrow();
	await expect(source.packMany([{ ...row, userId: 'missing' }])).rejects.toThrow();
});

test('repeated success, empty result, validation failure and real PostgreSQL failures leave the audit rows intact', async () => {
	const { dataSource: db } = resources;
	const snapshot = () => db.getRepository(MiModerationLog).find({ order: { id: 'ASC' } });
	const before = await snapshot();
	await compare({ limit: 100 });
	await compare({ search: 'none' });
	await compare({ limit: 0 });
	for (const table of ['moderation_log', 'user_profile']) {
		await db.query(`ALTER TABLE "${table}" RENAME TO "${table}_unavailable"`);
		try {
			await expect(source.call({}, { id: actors.root.id })).rejects.toThrow();
			const response = await post();
			expect(response.status).toBe(500);
			expect((await response.json()).error).toMatchObject({ code: 'INTERNAL_ERROR', kind: 'server' });
		} finally {
			await db.query(`ALTER TABLE "${table}_unavailable" RENAME TO "${table}"`);
		}
		await compare({ limit: 1 });
		expect(await snapshot()).toEqual(before);
	}
});
