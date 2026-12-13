/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { Redis } from 'ioredis';
import ts from 'typescript';
import { IsNull } from 'typeorm';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import {
	MiAccessToken, MiBlocking, MiFollowing, MiFollowRequest, MiMeta, MiMuting, MiNote,
	MiRenoteMuting, MiUser, MiUserMemo, MiUserNotePining, MiUserProfile, MiUserSecurityKey,
} from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { createTestLogger } from '../helpers/logger.js';
import { createPinnedUserDetail } from '../helpers/pinned-user-detail.js';
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let publisher: Redis;
let url: string;
let meta: MiMeta;
let source: (raw: unknown, viewer: { id: string } | null) => Promise<Record<string, unknown>[]>;
const codec = createIdCodec('aidx');
const now = Date.now() - 10_000;
const [local, remote, viewer, pin, note, follow, memo, moderator] = Array.from({ length: 8 }, (_, i) => codec.newId(now + i));
const native = 'native0000000001';
const selfToken = 'native0000000002';
const moderatorToken = 'native0000000003';
const scoped = 'pinned-users-scope-free-access-token';
const accounts = ['@ALICE@remote.test@ignored', 'alice@REMOTE.TEST', 'missing', '@ALICE', 'alice@example.test', 'alice@', 'alice@remote.test'];

function fixture(name: string, hash: string) {
	const text = readFileSync(new URL(`../fixtures/pinned-users/${name}.ts.txt`, import.meta.url), 'utf8');
	expect(createHash('sha256').update(text).digest('hex')).toBe(hash);
	return ts.createSourceFile(`${name}.ts`, text, ts.ScriptTarget.Latest, true);
}

function compileSource(receiver: object) {
	const endpoint = fixture('endpoint', '778d6a08178ea6d5d851309f922ecb3fa124bf7ed63995d613d64f63ecf5b5b5');
	const acct = fixture('acct', 'c1ceb56ab1f159d2a8261ac57c0c5f8b20330505a16dc08e572f30a15140e49d');
	const parser = acct.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'parse')!;
	const owner = endpoint.statements.find(ts.isClassDeclaration)!;
	const constructor = owner.members.find(ts.isConstructorDeclaration)!;
	const statement = constructor.body!.statements[0] as ts.ExpressionStatement;
	const callback = (statement.expression as ts.CallExpression).arguments[2];
	const declarations = endpoint.statements.filter(ts.isVariableStatement).map(node => node.getText().replace(/^export /, '')).join('\n');
	const text = `${parser.getText().replace(/^export /, '')}\nconst Acct = { parse };\n${declarations}\nfunction run() { return ${callback.getText()}; }`;
	const js = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
	const pinned = new Function('IsNull', `${js}\nreturn { meta, paramDef, run };`)(IsNull);
	expect(pinned.meta).toMatchObject({ requireCredential: false, res: { items: { ref: 'UserDetailed' } } });
	expect(pinned.meta.allowGet).toBeUndefined();
	expect(pinned.meta.kind).toBeUndefined();
	expect(pinned.paramDef).toEqual({ type: 'object', properties: {}, required: [] });
	return pinned.run.call(receiver) as typeof source;
}

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createTestLogger('pinned-users'));
	const db = resources.dataSource;
	const users = db.getRepository(MiUser);
	const profiles = db.getRepository(MiUserProfile);
	const metas = db.getRepository(MiMeta);
	await users.insert([
		{ id: local, username: 'Alice', usernameLower: 'alice', token: selfToken, followersCount: 9, followingCount: 4 },
		{ id: remote, username: 'aLiCe', usernameLower: 'alice', host: 'remote.test', uri: 'https://remote.test/users/alice', isSuspended: true },
		{ id: viewer, username: 'viewer', usernameLower: 'viewer', token: native, isSuspended: true },
		{ id: moderator, username: 'moderator', usernameLower: 'moderator', token: moderatorToken },
	]);
	await profiles.insert([
		{ userId: local, description: 'Local profile', followersVisibility: 'followers', followingVisibility: 'private',
			followedMessage: 'Welcome', moderationNote: 'moderator only', twoFactorEnabled: true, email: 'local@example.test' },
		{ userId: remote, description: 'Remote profile', publicReactions: true },
	]);
	await db.getRepository(MiUserSecurityKey).insert({ id: 'pinned-users-key', userId: local, name: 'private key name', publicKey: 'public key' });
	await db.getRepository(MiNote).insert({ id: note, userId: local, text: 'Pinned note', visibility: 'public' });
	await db.getRepository(MiUserNotePining).insert({ id: pin, userId: local, noteId: note });
	await db.getRepository(MiUserMemo).insert({ id: memo, userId: viewer, targetUserId: local, memo: 'viewer only' });
	await db.getRepository(MiFollowing).insert({ id: follow, followerId: viewer, followeeId: local, withReplies: true, notify: 'normal' });
	await db.getRepository(MiAccessToken).insert({ id: 'pinned-scope', userId: viewer, token: scoped, hash: scoped, permission: [] });
	await metas.insert({ id: 'z', pinnedUsers: accounts, rootUserId: moderator });
	meta = await metas.findOneByOrFail({ id: 'z' });
	const userEntityService = createPinnedUserDetail({
		config: { url: database.config.url, host: new URL(database.config.url).host }, meta,
		usersRepository: users,
		userProfilesRepository: profiles,
		userSecurityKeysRepository: db.getRepository(MiUserSecurityKey),
		userNotePiningsRepository: db.getRepository(MiUserNotePining),
		followingsRepository: db.getRepository(MiFollowing),
		followRequestsRepository: db.getRepository(MiFollowRequest),
		blockingsRepository: db.getRepository(MiBlocking),
		mutingsRepository: db.getRepository(MiMuting),
		renoteMutingsRepository: db.getRepository(MiRenoteMuting),
		userMemosRepository: db.getRepository(MiUserMemo),
		roleService: {
			isModerator: ({ id }: { id: string }) => id === moderator,
			isAdministrator: ({ id }: { id: string }) => id === moderator,
			getUserRoles: async () => [],
			getUserBadgeRoles: async () => [],
			getUserPolicies: async () => ({ canPublicNote: true, chatAvailability: 'available' }),
		},
		federatedInstanceService: { federatedInstanceCache: { fetch: async () => null } },
		customEmojiService: { populateEmojis: () => ({}) },
		idService: { parse: (id: string) => ({ date: new Date(codec.createdAtFromId(id)) }) },
		noteEntityService: { packMany: (notes: MiNote[]) => notes.map(({ id, text }) => ({ id, text })) },
		isLocalUser: (user: MiUser) => user.host === null,
		announcementService: { getUnreadAnnouncements: async () => [] },
		chatService: { hasUnreadMessages: () => false },
		getNotificationsInfo: () => ({ hasUnread: false, unreadCount: 0 }),
		getHasUnreadAntenna: () => false,
		getHasPendingReceivedFollowRequest: () => false,
	});
	source = compileSource({ serverSettings: meta, usersRepository: users, userEntityService });
	publisher = new Redis(database.config.redisForPubsub);
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
	if (server) {
		await closeHttp(server);
		await drainHttpAppWork(app);
	}
	publisher?.disconnect();
	await resources?.close();
	await database?.close();
});

function request(raw: unknown, bearer?: string) {
	return fetch(`${url}/api/pinned-users`, {
		method: 'POST', headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
		body: JSON.stringify(raw),
	});
}

function comparable(users: Record<string, unknown>[]) {
	return JSON.parse(JSON.stringify(users.map(user => ({
		...user, pinnedNotes: (user.pinnedNotes as { id: string; text: string }[]).map(({ id, text }) => ({ id, text })),
	}))));
}

test.each([
	{ name: 'anonymous', token: undefined, me: null },
	{ name: 'suspended native viewer', token: native, me: { id: viewer } },
	{ name: 'app token without scopes', token: scoped, me: { id: viewer } },
	{ name: 'moderator', token: moderatorToken, me: { id: moderator } },
])('ordinary HTTP matches pinned UserDetailedNotMe for $name', async ({ token, me }) => {
	const body = { i: token, ignored: true };
	const response = await request(body);
	expect(response.status).toBe(200);
	const actual = await response.json();
	expect(actual.map((user: { id: string }) => user.id)).toEqual([remote, local, remote]);
	expect(comparable(actual)).toEqual(comparable(await source(body, me)));
});

test('a pinned viewer receives the shared self fields and no secrets', async () => {
	const response = await request({ i: selfToken });
	expect(response.status).toBe(200);
	const actual = comparable(await response.json());
	const expected = comparable(await source({}, { id: local }));
	const sourceSelf = expected[1];
	expect(sourceSelf).toHaveProperty('unreadAnnouncements', []);
	expect(actual[1]).toMatchObject({
		id: sourceSelf.id, followersCount: sourceSelf.followersCount, followingCount: sourceSelf.followingCount,
		pinnedNotes: sourceSelf.pinnedNotes, twoFactorEnabled: sourceSelf.twoFactorEnabled, securityKeys: sourceSelf.securityKeys,
	});
	expect(actual[1]).not.toHaveProperty('email');
	expect(actual[1]).not.toHaveProperty('securityKeysList');
	expect(actual[0]).toEqual(expected[0]);
});

test('HTTP auth precedes validation and rejects an invalid bearer without falling back to a native token', async () => {
	const invalid = await request({ i: native }, 'invalid-bearer');
	expect(invalid.status).toBe(401);
	expect(await invalid.json()).toMatchObject({ error: { code: 'AUTHENTICATION_FAILED' } });
	const bearer = await request({ i: 'invalid-bearer' }, native);
	expect(bearer.status).toBe(200);
	expect(comparable(await bearer.json())).toEqual(comparable(await source({}, { id: viewer })));
	const malformed = await request([]);
	expect(malformed.status).toBe(400);
	expect(await malformed.json()).toMatchObject({ error: { code: 'INVALID_PARAM', info: { param: '#/type', reason: 'must be object' } } });
	expect((await fetch(`${url}/api/pinned-users`)).status).toBe(405);
});

test.each(['user', 'user_profile'] as const)('fixed callback and HTTP both fail when %s cannot be read', async table => {
	const db = resources.dataSource;
	await db.query(`ALTER TABLE "${table}" RENAME TO "${table}_pinned_unavailable"`);
	try {
		const response = await request({});
		expect(response.status).toBe(500);
		expect(await response.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
		await expect(source({}, null)).rejects.toMatchObject({ code: '42P01' });
	} finally {
		await db.query(`ALTER TABLE "${table}_pinned_unavailable" RENAME TO "${table}"`);
	}
	expect((await request({})).status).toBe(200);
});

test('HTTP shutdown waits for a pending account lookup after another lookup fails', async () => {
	const repository = resources.dataSource.getRepository(MiUser);
	const findOne = repository.findOne.bind(repository);
	const accepted = Promise.withResolvers<void>();
	const failed = Promise.withResolvers<void>();
	const allowFailure = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const lookup = vi.spyOn(repository, 'findOne').mockImplementation(async options => {
		const where = options.where;
		if (where && !Array.isArray(where) && where.usernameLower === 'alice' && where.host === 'REMOTE.TEST') {
			await allowFailure.promise;
			failed.resolve();
			throw new Error('One pinned account lookup failed');
		}
		if (where && !Array.isArray(where) && where.usernameLower === 'missing') {
			accepted.resolve();
			await release.promise;
		}
		return findOne(options);
	});
	const listener = await listenHttp(app, { port: 0 });
	const port = (listener.address() as { port: number }).port;
	const response = fetch(`http://127.0.0.1:${port}/api/pinned-users`, {
		method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
	});
	let closing: Promise<void> | undefined;
	try {
		await accepted.promise;
		closing = closeHttp(listener);
		allowFailure.resolve();
		await failed.promise;
		expect(await Promise.race([closing.then(() => 'closed'), setTimeout(100, 'waiting')])).toBe('waiting');

		release.resolve();
		const result = await response;
		expect(result.status).toBe(500);
		expect(await result.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
		await closing;
	} finally {
		allowFailure.resolve();
		release.resolve();
		await Promise.allSettled([response, closing ?? closeHttp(listener)]);
		lookup.mockRestore();
	}
});

test('Meta changes are observed through Redis for a missing-only and an empty configuration', async () => {
	const metas = resources.dataSource.getRepository(MiMeta);
	const topic = new URL(database.config.url).host;
	for (const pinnedUsers of [['missing', 'alice@REMOTE.TEST'], []]) {
		await metas.update(meta.id, { pinnedUsers });
		const before = { ...meta };
		const after = await metas.findOneByOrFail({ id: meta.id });
		await publisher.publish(topic, JSON.stringify({ channel: 'internal', message: { type: 'metaUpdated', body: { before, after } } }));
		await vi.waitFor(async () => expect((await resources.meta.fetch()).pinnedUsers).toEqual(pinnedUsers));
		meta.pinnedUsers = pinnedUsers;
		const response = await request({});
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual(await source({}, null));

		await resources.dataSource.query('ALTER TABLE user_profile RENAME TO user_profile_pinned_unavailable');
		try {
			const noMatches = await request({});
			expect(noMatches.status).toBe(200);
			expect(await noMatches.json()).toEqual([]);
			await expect(source({}, null)).rejects.toMatchObject({ code: '42P01' });
		} finally {
			await resources.dataSource.query('ALTER TABLE user_profile_pinned_unavailable RENAME TO user_profile');
		}
	}
});
