/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiAccessToken, MiFollowing, MiModerationLog, MiRole, MiRoleAssignment, MiSignin, MiUser, MiUserIp, MiUserMemo, MiUserProfile, MiUserSecurityKey } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createAdminUsersSource } from '../helpers/admin-users-source.js';
import { createTestDatabase } from '../helpers/database.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import type { Server } from 'node:http';
import type { MiAdminUsersEndpoint } from '../helpers/admin-users-source.js';

const paths = {
	'find-by-email': 'admin/accounts/find-by-email',
	'get-user-ips': 'admin/get-user-ips',
	'show-user': 'admin/show-user',
	'show-users': 'admin/show-users',
} satisfies Record<MiAdminUsersEndpoint, string>;
const scopes = {
	'find-by-email': 'read:admin:account',
	'get-user-ips': 'read:admin:user-ips',
	'show-user': 'read:admin:show-user',
	'show-users': 'read:admin:show-user',
} satisfies Record<MiAdminUsersEndpoint, string>;
const clock = Date.now();
const email = 'Reader+Mixed@example.test';
const access: Record<string, { token: string; actorId: string | null; permissions?: string[] }> = {};
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let server: Server;
let url: string;
let actors: Awaited<ReturnType<typeof seedRoleHttp>>['actors'];
let compareSource: Awaited<ReturnType<typeof createAdminUsersSource>>;
let targetId: string;
let remoteId: string;
let noProfileId: string;
let activeRoleId: string;
let ips: { ip: string; createdAt: string }[];

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	const maxFileSize = 12 * 1024 * 1024 + 1024;
	database.config.maxFileSize = maxFileSize;
	resources = await connectResources(database.config, createLogger('admin-users', () => {}));
	const db = resources.dataSource;
	const seeded = await seedRoleHttp(db);
	actors = seeded.actors;
	const id = (offset: number) => seeded.codec.newId(clock - 5000 + offset);
	targetId = id(1);
	remoteId = id(2);
	noProfileId = id(3);

	const users = db.getRepository(MiUser);
	const profiles = db.getRepository(MiUserProfile);
	await users.insert([
		{ id: targetId, username: 'Pre_fix', usernameLower: 'pre_fix', followersCount: 91, updatedAt: new Date(clock - 100), lastActiveDate: new Date(clock - 400), isHibernated: true },
		{ id: remoteId, username: 'Prefix', usernameLower: 'prefix', host: 'remote.test', followersCount: 90, updatedAt: new Date(clock - 200), lastActiveDate: null },
		{ id: noProfileId, username: 'MissingProfile', usernameLower: 'missingprofile', followersCount: 89 },
	]);
	const accountNames = ['root', 'administrator', 'moderator', 'ordinary', 'expired', 'suspended'];
	for (const [index, name] of accountNames.entries()) {
		const account = actors[name];
		await users.update(account.id, {
			followersCount: index, updatedAt: new Date(clock - 6 * 86400000 + index), lastActiveDate: new Date(clock - 10000 + index),
		});
		await profiles.insert({ userId: account.id });
		access[name] = { actorId: account.id, token: account.token };
	}
	await profiles.insert([
		{
			userId: targetId, email, emailVerified: true, followedMessage: 'Thanks for following',
			description: 'Public description', followersVisibility: 'private', moderationNote: 'Moderation record',
			preventAiLearning: true, alwaysMarkNsfw: true, carefulBot: true, twoFactorEnabled: true,
			mutedWords: ['foo', ['bar', 'baz']], mutedInstances: ['muted.test'],
			notificationRecieveConfig: { note: { type: 'never' } },
		},
		{ userId: remoteId, description: 'Remote profile', email: 'remote@example.test' },
	]);
	await db.getRepository(MiFollowing).insert({
		id: id(4), followerId: actors.moderator.id, followeeId: targetId, withReplies: true, notify: 'normal',
	});
	await db.getRepository(MiUserMemo).insert([
		{ id: id(5), userId: actors.moderator.id, targetUserId: targetId, memo: 'Viewer private memo' },
		{ id: id(6), userId: actors.root.id, targetUserId: targetId, memo: 'Root private memo' },
	]);
	await db.getRepository(MiUserSecurityKey).insert({ id: 'key-fixture', userId: targetId, name: 'Key', publicKey: 'test-key' });

	activeRoleId = id(10);
	const conditionalId = id(11);
	const expiredRoleId = id(12);
	const timestamps = { updatedAt: new Date(clock), lastUsedAt: new Date(clock) };
	await db.getRepository(MiRole).save([
		{
			id: activeRoleId, name: 'Private manual policy', description: 'role detail', asBadge: true, ...timestamps,
			policies: { canPublicNote: { value: false, useDefault: false, priority: 2 } },
		},
		{
			id: conditionalId, name: 'Remote moderator', description: '', ...timestamps, isModerator: true,
			target: 'conditional', condFormula: { id: 'remote', type: 'isRemote' },
		},
		{ id: expiredRoleId, name: 'Old moderator', description: '', isModerator: true, ...timestamps },
	]);
	await db.getRepository(MiRoleAssignment).insert([
		{ id: id(13), userId: targetId, roleId: activeRoleId },
		{ id: id(14), userId: targetId, roleId: expiredRoleId, expiresAt: new Date(0) },
		{ id: id(15), userId: remoteId, roleId: activeRoleId, expiresAt: new Date(0) },
	]);
	await db.getRepository(MiSignin).save([
		{ id: id(16), userId: targetId, ip: '192.0.2.3', headers: { 'user-agent': 'test-fixture', nested: ['one', 'two'] }, success: true },
		{ id: id(17), userId: targetId, ip: '2001:db8::4', headers: {}, success: false },
		{ id: id(18), userId: remoteId, ip: '2001:db8::5', headers: {}, success: true },
	]);
	const ipRows = Array.from({ length: 33 }, (_, index) => ({
		id: id(100 + index),
		userId: targetId,
		ip: index === 32 ? '2001:db8::1' : `192.0.2.${index + 1}`,
		createdAt: new Date(clock - index * 1000),
	}));
	await db.getRepository(MiUserIp).insert([
		...ipRows,
		{ id: id(200), userId: remoteId, ip: '2001:db8::7', createdAt: new Date(clock) },
	]);
	ips = ipRows.reverse().slice(0, 30).map(({ ip, createdAt }) => ({ ip, createdAt: createdAt.toISOString() }));

	for (const [index, name] of Object.keys(paths).entries()) {
		const token = `access-admin-users-${name}`;
		const scope = scopes[name as MiAdminUsersEndpoint];
		const actorId = name.startsWith('show-') ? actors.moderator.id : actors.administrator.id;
		access[name] = { token, actorId, permissions: [scope] };
		await db.getRepository(MiAccessToken).insert({ id: id(300 + index), userId: actorId, token, hash: `hash-${token}`, permission: [scope] });
	}
	access.guest = { token: '', actorId: null };
	access.wrongScope = { token: actors.readScope.token, actorId: actors.root.id, permissions: ['read:admin:roles'] };

	compareSource = await createAdminUsersSource(db.manager, { url: database.config.url, maxFileSize }, seeded.codec.createdAtFromId);
	server = await listenHttp(createBackendHttpApp(resources, database.config), { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
});

afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	await resources?.close();
	await database?.close();
});

function post(name: MiAdminUsersEndpoint, input: object, token: string) {
	return fetch(`${url}/${paths[name]}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
		body: JSON.stringify(input),
	});
}

const selfOnlyFields = [
	'avatarId', 'bannerId', 'followedMessage', 'isModerator', 'isAdmin', 'injectFeaturedNote', 'receiveAnnouncementEmail',
	'alwaysMarkNsfw', 'autoSensitive', 'carefulBot', 'autoAcceptFollowed', 'followApprovalLocalSeconds', 'followApprovalRemoteSeconds',
	'noCrawle', 'preventAiLearning', 'isExplorable', 'isDeleted', 'twoFactorBackupCodesStock', 'hideOnlineStatus',
	'hasUnreadSpecifiedNotes', 'hasUnreadMentions', 'hasUnreadChatMessages', 'hasUnreadAnnouncement', 'unreadAnnouncements',
	'hasUnreadAntenna', 'hasUnreadChannel', 'hasUnreadNotification', 'hasPendingReceivedFollowRequest', 'unreadNotificationsCount',
	'mutedWords', 'hardMutedWords', 'mutedInstances', 'mutingNotificationTypes', 'notificationRecieveConfig', 'emailNotificationTypes',
	'achievements', 'loggedInDays', 'policies',
];

async function compare(name: MiAdminUsersEndpoint, input: object, viewer = 'root') {
	const { actorId, token, permissions } = access[viewer];
	const expected = await compareSource(name, input, actorId, permissions);
	const response = await post(name, input, token);
	const body = await response.json();
	expect(response.status).toBe(expected.status);
	if (expected.status === 500) {
		expect(body.error).toMatchObject({ code: 'INTERNAL_ERROR', kind: 'server', info: { e: { message: expected.diagnosticMessage } } });
	} else {
		const value = expected.body;
		if (name === 'show-users' && Array.isArray(value)) {
			const self = value.find(user => user.id === actorId);
			if (self) {
				for (const field of selfOnlyFields) {
					delete self[field];
				}
			}
		}
		expect(body).toEqual(value);
	}
	return body;
}

test.each(Object.keys(paths) as MiAdminUsersEndpoint[])('%s authenticates real native and delegated tokens before schema validation', async name => {
	const adminOnly = name === 'find-by-email' || name === 'get-user-ips';
	for (const viewer of ['guest', 'ordinary', 'expired', 'suspended', 'wrongScope', ...(adminOnly ? ['moderator'] : [])]) {
		await compare(name, { limit: 0 }, viewer);
	}
	for (const viewer of [name, 'administrator', ...(!adminOnly ? ['moderator'] : [])]) {
		await compare(name, { limit: 0 }, viewer);
	}
	const invalid = await post(name, {}, actors.invalid.token);
	expect(invalid.status).toBe(401);
	expect((await invalid.json()).error.code).toBe('AUTHENTICATION_FAILED');
	expect((await fetch(`${url}/${paths[name]}`)).status).toBe(405);
});

test.each([
	['find-by-email', { email: null }], ['find-by-email', { email: [] }],
	['get-user-ips', { userId: 'bad_id' }], ['show-user', { userId: null }],
	['show-users', { limit: 101 }], ['show-users', { limit: 1.5 }], ['show-users', { offset: '1' }],
	['show-users', { sort: 'unknown' }], ['show-users', { state: 'unknown' }], ['show-users', { origin: 'unknown' }],
	['show-users', { hostname: false }], ['show-users', { username: 1 }], ['show-users', { offset: -1 }],
] as const)('%s matches fixed input and errors for %j', async (endpoint, input) => {
	await compare(endpoint, input);
});

test('finding by email uses the exact string and anonymous detail even for a scoped administrator', async () => {
	const matched = await compare('find-by-email', { email }, 'find-by-email');
	expect(matched).toMatchObject({ id: targetId, description: 'Public description', followersCount: 0, memo: null });
	for (const field of ['email', 'emailVerified', 'moderationNote', 'twoFactorEnabled', 'securityKeys', 'signins', 'isFollowing']) {
		expect(matched).not.toHaveProperty(field);
	}
	for (const nonMatch of [email.toLowerCase(), 'Reader+Mixed', '', ` ${email}`]) {
		const error = await compare('find-by-email', { email: nonMatch });
		expect(error.error.code).toBe('USER_NOT_FOUND');
	}
});

test('IP history isolates users, returns at most 30 by descending ID, and permits an absent target', async () => {
	expect(await compare('get-user-ips', { userId: targetId }, 'get-user-ips')).toEqual(ips);
	expect(await compare('get-user-ips', { userId: remoteId })).toMatchObject([{ ip: '2001:db8::7' }]);
	expect(await compare('get-user-ips', { userId: actors.ordinary.id })).toEqual([]);
	expect(await compare('get-user-ips', { userId: 'missing' })).toEqual([]);
});

test('explicit admin detail returns settings and login history with effective policy and role data', async () => {
	const details = await compare('show-user', { userId: targetId }, 'show-user');
	expect(details).toMatchObject({
		email, emailVerified: true, moderationNote: 'Moderation record', isHibernated: true,
		isModerator: false, isSilenced: true,
		policies: { maxFileSizeMb: 12, canPublicNote: false },
		roles: [{ id: activeRoleId, usersCount: 1 }],
		roleAssigns: [{ roleId: activeRoleId, expiresAt: null }],
		signins: [{ success: true }, { success: false }],
	});
	for (const field of ['username', 'avatarUrl', 'memo', 'password', 'token', 'twoFactorSecret']) {
		expect(details).not.toHaveProperty(field);
	}
	const remoteDetails = await compare('show-user', { userId: remoteId }, 'moderator');
	expect(remoteDetails).toMatchObject({ isModerator: true, moderationNote: '', roleAssigns: [], roles: [{ name: 'Remote moderator', usersCount: 0 }] });
});

test('moderators cannot retrieve admin detail and unknown users or missing profiles follow the fixed error contract', async () => {
	for (const userId of [actors.root.id, actors.administrator.id]) {
		const denied = await compare('show-user', { userId }, 'moderator');
		expect(denied.error.info.e.message).toBe('cannot show info of admin');
		await compare('show-user', { userId }, 'administrator');
	}
	for (const userId of ['missing', noProfileId]) {
		const missing = await compare('show-user', { userId });
		expect(missing.error.info.e.message).toBe('user not found');
	}
});

test.each([
	{ origin: 'local', state: 'available', username: 'pre' },
	{ origin: 'remote', hostname: 'REMOTE.TEST', username: 'PRE' },
	{ origin: 'local', hostname: 'REMOTE.TEST' }, { origin: 'remote', hostname: null },
	{ origin: 'combined', state: 'alive' }, { state: 'suspended' },
	{ state: 'admin' }, { state: 'moderator' }, { state: 'adminOrModerator' },
	{ username: 'PRE_' }, { username: 'pre%' }, { username: 'pre\\' },
	{ username: 'absent' }, { username: null, hostname: '', limit: 100, offset: 500 },
	{ username: 'pre', sort: '+follower', limit: 1, offset: 1 },
	{ username: 'pre', sort: '-follower' },
	{ username: 'pre', sort: '+createdAt' }, { username: 'pre', sort: '-createdAt' },
	{ username: 'pre', sort: '+updatedAt' }, { username: 'pre', sort: '-updatedAt' },
	{ username: 'pre', sort: '+lastActiveDate' }, { username: 'pre', sort: '-lastActiveDate' },
])('user listing compares conditions, order, and pagination with fixed handlers for %j', async input => {
	await compare('show-users', input, 'moderator');
});

test('only stored role assignments feed list filters, including expired ones and excluding implicit moderators', async () => {
	const adminUsers = await compare('show-users', { state: 'admin' });
	expect(adminUsers.map((user: { id: string }) => user.id).sort()).toEqual([actors.administrator.id, actors.expired.id, actors.suspended.id].sort());
	const moderators = await compare('show-users', { state: 'moderator' });
	expect(moderators.map((user: { id: string }) => user.id).sort()).toEqual([actors.moderator.id, targetId].sort());
});

test('the user list retains the viewer relation, memo, MFA visibility, and moderation note', async () => {
	const [user] = await compare('show-users', { username: 'pre_' }, 'moderator');
	expect(user).toMatchObject({
		id: targetId, followersCount: 91, memo: 'Viewer private memo', moderationNote: 'Moderation record',
		isFollowing: true, followedMessage: 'Thanks for following', withReplies: true, twoFactorEnabled: true, securityKeys: true,
	});
	expect(user).not.toHaveProperty('signins');
	expect(user).not.toHaveProperty('email');
	const [administrator] = await compare('show-users', { username: 'administrator' }, 'moderator');
	expect(administrator).toMatchObject({ id: actors.administrator.id, twoFactorEnabled: false });
	expect(administrator).not.toHaveProperty('signins');
	const [self] = await compare('show-users', { username: 'moderator' }, 'moderator');
	expect(self).toMatchObject({ id: actors.moderator.id, twoFactorEnabled: false });
	expect(self).not.toHaveProperty('unreadAnnouncements');
});

test('the default retrievable page has ten results in ascending ID order', async () => {
	const db = resources.dataSource;
	await db.getRepository(MiUserProfile).insert({ userId: noProfileId });
	const { newId } = createIdCodec('aidx');
	const extensions = [1, 2, 3].map(offset => newId(clock - 86400000 + offset));
	try {
		await db.getRepository(MiUser).insert(extensions.map(id => ({ id, username: id, usernameLower: id })));
		await db.getRepository(MiUserProfile).insert(extensions.map(userId => ({ userId })));
		const actual = await compare('show-users', {});
		expect(actual).toHaveLength(10);
		const ids = actual.map((row: { id: string }) => row.id);
		expect(ids).toEqual([...ids].sort());
	} finally {
		await db.getRepository(MiUser).delete(extensions);
		await db.getRepository(MiUserProfile).delete({ userId: noProfileId });
	}
});

test('read operations do not add moderation logs or alter persisted signin and IP history', async () => {
	const db = resources.dataSource;
	const signins = db.getRepository(MiSignin);
	const ips = db.getRepository(MiUserIp);
	const signinHistory = await signins.find({ order: { id: 'ASC' } });
	const ipHistory = await ips.find({ order: { id: 'ASC' } });
	await compare('find-by-email', { email });
	await compare('get-user-ips', { userId: targetId });
	await compare('show-user', { userId: targetId });
	await compare('show-users', { username: 'pre' });
	expect(await signins.find({ order: { id: 'ASC' } })).toEqual(signinHistory);
	expect(await ips.find({ order: { id: 'ASC' } })).toEqual(ipHistory);
	expect(await db.getRepository(MiModerationLog).count()).toBe(0);
});
