/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import {
	MiAccessToken, MiBlocking, MiFollowing, MiFollowRequest, MiMeta, MiMuting, MiRenoteMuting, MiUser, MiUserMemo,
	MiUserNotePining, MiUserProfile, MiUserSecurityKey,
} from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { createUserDetailReader } from '../../src/composition/user-detail.js';
import { createUserMuteList } from '../../src/modules/user-mute/list.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createUserMuteListStore } from '../../src/platform/database/user-mute-list.js';
import { createUserRelationStore } from '../../src/platform/database/user-relation.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { createTestLogger } from '../helpers/logger.js';
import { createPinnedUserDetail } from '../helpers/pinned-user-detail.js';
import { createPinnedMuteList } from '../helpers/user-mute-list-source.js';
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let server: Server;
let url: string;
let users: ReturnType<typeof createUserDetailReader>;
let sourceUsers: ReturnType<typeof createPinnedUserDetail>;
const kinds = ['mute', 'renote-mute'] as const;
const now = Date.now();
const ids = createIdCodec('aidx');
const id = (index: number) => ids.newId(now - 10000 + index * 10);
const viewer = id(1);
const other = id(2);
const empty = id(3);
const targets = Array.from({ length: 33 }, (_, index) => id(10 + index));
const muteIds = targets.map((_, index) => id(100 + index));
const renoteIds = targets.map((_, index) => id(200 + index));
const viewerToken = 'viewer-mutes-001';
const otherToken = 'other--mutes-001';
const emptyToken = 'empty--mutes-001';
const readToken = 'scoped-read-mutes-token';
const writeToken = 'scoped-write-mutes-token';
const expiry = [new Date(now - 1), new Date(now), new Date(now + 86400000)];

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createTestLogger('user-mute-list'));
	const db = resources.dataSource;
	await db.getRepository(MiUser).insert([
		{ id: viewer, username: 'viewer', usernameLower: 'viewer', token: viewerToken },
		{ id: other, username: 'other', usernameLower: 'other', token: otherToken },
		{ id: empty, username: 'empty', usernameLower: 'empty', token: emptyToken },
		...targets.map((id, index) => ({
			id, username: `target${index}`, usernameLower: `target${index}`, followersCount: 7, followingCount: 8,
		})),
	]);
	await db.getRepository(MiUserProfile).insert([
		{ userId: viewer }, { userId: other }, { userId: empty },
		...targets.map(userId => ({
			userId, followersVisibility: 'followers' as const, followingVisibility: 'private' as const,
			followedMessage: 'visible to followers', moderationNote: 'target private moderation note',
			twoFactorEnabled: true, usePasswordLessLogin: true, email: 'target-private@example.test',
		})),
	]);
	await db.getRepository(MiUserSecurityKey).insert({ id: 'target-private-key', userId: targets[0], name: 'target key', publicKey: 'target public key' });
	await db.getRepository(MiUserMemo).insert([
		{ id: id(250), userId: viewer, targetUserId: targets[0], memo: 'viewer memo' },
		{ id: id(251), userId: other, targetUserId: targets[0], memo: 'other memo' },
		{ id: id(252), userId: targets[0], targetUserId: viewer, memo: 'target private memo' },
	]);
	await db.getRepository(MiFollowing).insert([
		{ id: id(260), followerId: viewer, followeeId: targets[0], withReplies: true, notify: 'normal' },
		{ id: id(261), followerId: targets[0], followeeId: viewer },
		{ id: id(262), followerId: targets[0], followeeId: other, withReplies: true, notify: 'normal' },
	]);
	await db.getRepository(MiFollowRequest).insert([
		{ id: id(263), followerId: viewer, followeeId: targets[1] },
		{ id: id(264), followerId: targets[2], followeeId: viewer },
	]);
	await db.getRepository(MiBlocking).insert([
		{ id: id(265), blockerId: viewer, blockeeId: targets[1] },
		{ id: id(266), blockerId: targets[2], blockeeId: viewer },
	]);
	await db.getRepository(MiMuting).insert([
		...targets.map((muteeId, index) => ({ id: muteIds[index], muterId: viewer, muteeId, expiresAt: expiry[index] ?? null })),
		{ id: id(267), muterId: other, muteeId: targets[0] },
		{ id: id(268), muterId: targets[0], muteeId: other },
	]);
	await db.getRepository(MiRenoteMuting).insert([
		...targets.map((muteeId, index) => ({ id: renoteIds[index], muterId: viewer, muteeId })),
		{ id: id(269), muterId: other, muteeId: targets[1] },
	]);
	await db.getRepository(MiAccessToken).insert([
		{ id: id(270), userId: viewer, token: readToken, hash: readToken, permission: ['read:mutes'] },
		{ id: id(271), userId: viewer, token: writeToken, hash: writeToken, permission: ['write:mutes'] },
	]);
	const meta = await db.getRepository(MiMeta).findOneBy({ id: 'singleton' }) ?? {};
	sourceUsers = createPinnedUserDetail({
		config: { url: database.config.url, host: new URL(database.config.url).host }, meta,
		usersRepository: db.getRepository(MiUser), userProfilesRepository: db.getRepository(MiUserProfile),
		userSecurityKeysRepository: db.getRepository(MiUserSecurityKey), userNotePiningsRepository: db.getRepository(MiUserNotePining),
		followingsRepository: db.getRepository(MiFollowing), followRequestsRepository: db.getRepository(MiFollowRequest),
		blockingsRepository: db.getRepository(MiBlocking), mutingsRepository: db.getRepository(MiMuting),
		renoteMutingsRepository: db.getRepository(MiRenoteMuting), userMemosRepository: db.getRepository(MiUserMemo),
		roleService: {
			isModerator: async () => false, getUserRoles: async () => [], getUserBadgeRoles: async () => [],
			getUserPolicies: async () => ({ canPublicNote: true, chatAvailability: 'available' }),
		},
		avatarDecorationService: { getAll: async () => [] },
		customEmojiService: { populateEmojis: async () => ({}) },
		idService: { parse: (rowId: string) => ({ date: new Date(ids.createdAtFromId(rowId)) }) },
		noteEntityService: { packMany: async () => [] },
		isLocalUser: (user: MiUser) => user.host === null,
	});
	users = createUserDetailReader(resources, database.config);
	server = await listenHttp(createBackendHttpApp(resources, database.config), { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	await users?.idle();
	await resources?.close();
	await database?.close();
});

function request(kind: typeof kinds[number], input: object = {}, token: string | null = viewerToken, bearer?: string) {
	return fetch(`${url}/api/${kind}/list`, {
		method: 'POST', headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
		body: JSON.stringify({ ...input, i: token }),
	});
}

function source(kind: typeof kinds[number]) {
	return createPinnedMuteList(kind, resources.dataSource.manager, sourceUsers, ids);
}

function json(value: unknown) {
	return JSON.parse(JSON.stringify(value));
}

test.each(kinds)('%s matches fixed list and both packers across ID/date page boundaries', async kind => {
	const rowIds = kind === 'mute' ? muteIds : renoteIds;
	const before = ids.createdAtFromId(rowIds[0]) - 1;
	const newest = rowIds.at(-1)!;
	const olderDate = ids.createdAtFromId(rowIds[1]) + 1;
	const newerDate = ids.createdAtFromId(rowIds[4]) - 1;
	const oracle = source(kind);
	const cases = [
		{ input: {}, expected: rowIds.slice(-30).reverse() },
		{ input: { limit: 100 }, expected: [...rowIds].reverse() },
		{ input: { limit: 2 }, expected: rowIds.slice(-2).reverse() },
		{ input: { untilId: rowIds.at(-2), limit: 2 }, expected: rowIds.slice(-4, -2).reverse() },
		{ input: { sinceId: rowIds[0], limit: 2 }, expected: rowIds.slice(1, 3) },
		{ input: { sinceId: rowIds[0], untilId: rowIds[3], limit: 2 }, expected: rowIds.slice(1, 3).reverse() },
		{ input: { sinceDate: olderDate, limit: 2 }, expected: rowIds.slice(2, 4) },
		{ input: { untilDate: newerDate, limit: 2 }, expected: rowIds.slice(2, 4).reverse() },
		{ input: { sinceDate: olderDate, untilDate: newerDate }, expected: rowIds.slice(2, 4).reverse() },
		{ input: { untilId: rowIds[2], sinceDate: newerDate }, expected: rowIds.slice(0, 2).reverse() },
		{ input: { sinceId: rowIds.at(-2), untilDate: before }, expected: [newest] },
		{ input: { sinceDate: 0, untilDate: 0, limit: 1 }, expected: [newest] },
		{ input: { untilDate: now + 60000, limit: 1 }, expected: [newest] },
		{ input: { sinceId: newest }, expected: [] },
		{ input: { untilDate: before }, expected: [] },
		{ input: { sinceId: newest, untilId: rowIds[0] }, expected: [] },
	];
	for (const { input, expected } of cases) {
		const compared = await oracle.list({ ...input }, { id: viewer });
		const response = await request(kind, input);
		expect(response.status, JSON.stringify(input)).toBe(200);
		expect(compared.map(row => row.id), JSON.stringify(input)).toEqual(expected);
		expect(await response.json()).toEqual(json(compared));
	}
});

test.each(kinds)('%s uses only the authenticated viewer’s relationships and private memo', async kind => {
	const db = resources.dataSource;
	const repository = kind === 'mute' ? db.getRepository(MiMuting) : db.getRepository(MiRenoteMuting);
	const before = await repository.find({ order: { id: 'ASC' } });
	const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
	const response = await request(kind, { limit: 100, userId: other, muterId: other }).finally(() => clock.mockRestore());
	expect(response.status).toBe(200);
	const rows = await response.json() as { muteeId: string; mutee: Record<string, unknown>; expiresAt?: string | null }[];
	const oracle = source(kind);
	expect(rows).toEqual(json(await oracle.list({ limit: 100 }, { id: viewer })));
	expect(rows).toHaveLength(targets.length);
	const byMutee = new Map(rows.map(row => [row.muteeId, row]));
	expect(byMutee.get(targets[0])!.mutee).toMatchObject({
		isFollowing: true, isFollowed: true, withReplies: true, notify: 'normal', memo: 'viewer memo', followersCount: 7,
		followingCount: 0, isMuted: true, isRenoteMuted: true, followedMessage: 'visible to followers',
	});
	expect(byMutee.get(targets[1])!.mutee).toMatchObject({ hasPendingFollowRequestFromYou: true, isBlocking: true });
	expect(byMutee.get(targets[2])!.mutee).toMatchObject({ hasPendingFollowRequestToYou: true, isBlocked: true });
	expect(byMutee.get(targets[3])!.mutee).toMatchObject({ isFollowing: false, isFollowed: false, withReplies: false, notify: 'none', memo: null });
	for (const { mutee } of rows) {
		for (const field of ['token', 'email', 'moderationNote', 'twoFactorEnabled', 'usePasswordLessLogin', 'securityKeys', 'securityKeysList', 'injectFeaturedNote']) {
			expect(mutee).not.toHaveProperty(field);
		}
	}
	if (kind === 'mute') {
		expect(targets.slice(0, 4).map(target => byMutee.get(target)!.expiresAt)).toEqual([...expiry.map(date => date.toISOString()), null]);
	} else {
		expect(rows.every(row => !('expiresAt' in row))).toBe(true);
	}
	const otherResponse = await request(kind, {}, otherToken);
	expect(otherResponse.status).toBe(200);
	const otherRows = await otherResponse.json() as typeof rows;
	expect(otherRows).toEqual(json(await oracle.list({}, { id: other })));
	expect(otherRows).toHaveLength(1);
	expect(otherRows[0].mutee).toMatchObject(kind === 'mute'
		? { memo: 'other memo', followersCount: 0, followingCount: 0, isMuted: true, isRenoteMuted: false, isFollowing: false, isFollowed: true, notify: 'none', withReplies: false }
		: { memo: null, isMuted: false, isRenoteMuted: true });
	expect(otherRows[0].mutee).not.toHaveProperty('followedMessage');
	const emptyResponse = await request(kind, {}, emptyToken);
	expect(emptyResponse.status).toBe(200);
	expect(await emptyResponse.json()).toEqual([]);
	expect(await oracle.list({}, { id: empty })).toEqual([]);
	expect(await repository.find({ order: { id: 'ASC' } })).toEqual(before);
});

test.each(kinds)('%s enforces native/scoped credential and validates input after authorization', async kind => {
	const oracle = source(kind);
	expect(oracle.meta).toMatchObject({ requireCredential: true, kind: 'read:mutes' });
	expect(oracle.meta.prohibitMoved).toBeUndefined();
	expect(oracle.meta.allowGet).toBeUndefined();
	for (const { token, code, status } of [
		{ token: null, code: 'CREDENTIAL_REQUIRED', status: 401 },
		{ token: 'invalid', code: 'AUTHENTICATION_FAILED', status: 401 },
		{ token: writeToken, code: 'PERMISSION_DENIED', status: 403 },
	]) {
		const response = await request(kind, { limit: 0 }, token);
		expect(response.status).toBe(status);
		expect(await response.json()).toHaveProperty('error.code', code);
	}
	const native = await request(kind, { limit: 1 });
	const scoped = await request(kind, { limit: 1 }, 'invalid', readToken);
	expect(native.status).toBe(200);
	expect(scoped.status).toBe(200);
	expect(await scoped.json()).toEqual(await native.json());
	for (const input of [
		{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { limit: '1' }, { sinceId: null }, { untilId: 'invalid!' },
		{ sinceDate: 1.5 }, { untilDate: '1' },
	]) {
		expect(oracle.validate(input)).toBe(false);
		const response = await request(kind, input);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: { code: 'INVALID_PARAM', id: '3d81ceae-475f-4600-b2a8-2bc116157532',
				info: { param: oracle.validate.errors![0].schemaPath, reason: oracle.validate.errors![0].message } },
		});
	}
	const get = await fetch(`${url}/api/${kind}/list`, { headers: { Authorization: `Bearer ${viewerToken}` } });
	expect(get.status).toBe(405);
	const viewerRepository = resources.dataSource.getRepository(MiUser);
	await viewerRepository.update(viewer, { isSuspended: true });
	try {
		const suspended = await request(kind, { limit: 0 }, writeToken);
		expect(suspended.status).toBe(403);
		expect(await suspended.json()).toHaveProperty('error.code', 'YOUR_ACCOUNT_SUSPENDED');
		await viewerRepository.update(viewer, { isSuspended: false, movedToUri: `${database.config.url}/users/${other}` });
		const moved = await request(kind, { limit: 1 }, readToken);
		expect(moved.status).toBe(200);
	} finally {
		await viewerRepository.update(viewer, { isSuspended: false, movedToUri: null });
	}
});

test.each(kinds)('%s pack supports saved IDs, eager rows, viewer context and ordered batches', async kind => {
	const manager = resources.dataSource.manager;
	const store = createUserMuteListStore(manager);
	const ports = {
		...store, users, readActor: createUserRelationStore(manager).readActor,
		idFromDate: ids.newId, createdAtFromId: ids.createdAtFromId,
	};
	const packer = createUserMuteList(ports);
	const pinned = source(kind).packer;
	const rowIds = kind === 'mute' ? muteIds : renoteIds;
	const repository = manager.getRepository<MiMuting | MiRenoteMuting>(kind === 'mute' ? MiMuting : MiRenoteMuting);
	const rows = await Promise.all([rowIds[3], rowIds[0], rowIds[1]].map(id => repository.findOneOrFail({
		where: { id }, relations: { mutee: true },
	})));
	expect(json(await packer.pack(kind, rowIds[0], null, now))).toEqual(json(await pinned.pack(rowIds[0], null)));
	expect(json(await packer.pack(kind, rows[1], viewer, now))).toEqual(json(await pinned.pack(rows[1], { id: viewer })));
	const hint = await users.readOne(targets[0], other, now);
	const sourceHint = await sourceUsers.pack(targets[0], { id: other }, { schema: 'UserDetailedNotMe' });
	const expectedHint = json(await pinned.pack(rows[1], { id: other }, { packedMutee: sourceHint }));
	const packerWithUnavailableReader = createUserMuteList({ ...ports, users: {
		...users, async readOne() {
			throw new Error('detailed user lookup unavailable');
		},
	} });
	expect(json(await packerWithUnavailableReader.pack(kind, rowIds[0], other, now, hint))).toEqual(expectedHint);

	const expectedBatch = json(await pinned.packMany(rows, { id: viewer }));
	expect(json(await packer.packMany(kind, rows, viewer, now))).toEqual(expectedBatch);
	const packerWithMissingBatchUser = createUserMuteList({ ...ports, users: {
		...users,
		readMany: (userIds, viewerId, now) => users.readMany(userIds.filter(id => id !== targets[0]), viewerId, now),
	} });
	expect(json(await packerWithMissingBatchUser.packMany(kind, rows, viewer, now))).toEqual(expectedBatch);
	await expect(packer.pack(kind, 'missing', viewer, now)).rejects.toThrow();
	await expect(pinned.pack('missing', { id: viewer })).rejects.toThrow();
});
