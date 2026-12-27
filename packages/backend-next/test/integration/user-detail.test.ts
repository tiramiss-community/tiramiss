/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import {
	MiAvatarDecoration, MiBlocking, MiEmoji, MiFollowing, MiFollowRequest, MiInstance, MiMeta, MiMuting, MiNote, MiNoteReaction,
	MiPage, MiPageLike, MiRenoteMuting, MiRole, MiRoleAssignment, MiUser, MiUserMemo, MiUserNotePining, MiUserProfile, MiUserSecurityKey,
} from 'backend-upstream/entities';
import { createUserDetailReader } from '../../src/composition/user-detail.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createUserRelationStore } from '../../src/platform/database/user-relation.js';
import { createUserMemoReader } from '../../src/platform/database/user-memo.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { assertMigrationsApplied } from '../../src/platform/database/check-migrations.js';
import { assertSchemaMatches } from '../../src/platform/database/check-schema.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { createTestLogger } from '../helpers/logger.js';
import { plainActor, startRemotePeer } from '../helpers/remote-peer.js';
import { createTestDatabase } from '../helpers/database.js';
import { createPinnedUserDetail, createPinnedNoteHints } from '../helpers/pinned-user-detail.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let peer: Awaited<ReturnType<typeof startRemotePeer>>;
let reader: ReturnType<typeof createUserDetailReader>;
let source: ReturnType<typeof createPinnedUserDetail>;
const now = Date.now();
const codec = createIdCodec('aidx');
const id = (n: number) => codec.newId(now - 2000 + n);
const local = id(1);
const remote = id(2);
const follower = id(3);
const moderator = id(4);
const decoration = id(5);
const pageId = id(6);
const noteOlder = id(7);
const noteNewer = id(8);
const publicRole = id(9);
const privateRole = id(10);
const missing = id(11);

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	await assertMigrationsApplied(database.config.database);
	await assertSchemaMatches(database.config.database);
	peer = await startRemotePeer();
	database.config.url = 'http://local.test';
	database.config.outboundHttp.proxy = peer.proxy;
	resources = await connectResources(database.config, createTestLogger('user-detail'));
	const db = resources.dataSource;
	const userRepo = db.getRepository(MiUser);
	const profileRepo = db.getRepository(MiUserProfile);
	const remoteUri = `${peer.origin}/users/remote`;
	const missingUri = `${peer.origin}/users/missing`;
	const meta = {
		id: 'singleton', rootUserId: moderator, iconUrl: 'https://local.test/icon.png', federation: 'all' as const,
		signToActivityPubGet: false, showRoleBadgesOfRemoteUsers: true,
	};
	await userRepo.insert([
		{ id: local, username: 'sys.user', usernameLower: 'sys.user', notesCount: 2, followersCount: 7, followingCount: 9,
				avatarDecorations: [{ id: decoration, angle: 20, flipH: false, offsetX: 0, offsetY: 2 }],
				alsoKnownAs: [missingUri, remoteUri], movedToUri: remoteUri },
		{ id: remote, username: 'remote', usernameLower: 'remote', host: 'remote.test', uri: remoteUri, emojis: ['party'],
				alsoKnownAs: [`http://local.test/users/${local}`], followersCount: 10, followingCount: 20, lastFetchedAt: new Date(now - 100) },
		{ id: follower, username: 'follower', usernameLower: 'follower' },
		{ id: moderator, username: 'moderator', usernameLower: 'moderator' },
	]);
	await db.getRepository(MiMeta).insert(meta);
	await db.getRepository(MiAvatarDecoration).insert({ id: decoration, name: 'decoration', description: '', url: 'https://local.test/decoration.png' });
	const emojiUrl = 'https://remote.test/party.png';
	await db.getRepository(MiEmoji).insert({ id: id(15), name: 'party', host: 'remote.test', originalUrl: emojiUrl, publicUrl: emojiUrl, type: 'image/png' });
	const instance = { name: 'Remote', softwareName: 'misskey', softwareVersion: '1.2.3', iconUrl: null, faviconUrl: null, themeColor: null };
	await db.getRepository(MiInstance).insert({ id: id(16), host: 'remote.test', firstRetrievedAt: new Date(now), ...instance });
	await db.getRepository(MiNote).insert([
		{ id: noteOlder, userId: local, text: 'older', visibility: 'public' },
		{ id: noteNewer, userId: local, text: 'newer', visibility: 'public' },
	]);
	await db.getRepository(MiUserNotePining).insert([
		{ id: id(17), userId: local, noteId: noteOlder },
		{ id: id(18), userId: local, noteId: noteNewer },
	]);
	await db.getRepository(MiPage).insert({ id: pageId, userId: local, updatedAt: new Date(now), name: 'pin', title: 'Pinned', alignCenter: false, font: 'sans-serif', visibility: 'public', content: [], variables: [] });
	await db.getRepository(MiPageLike).insert({ id: id(19), pageId, userId: follower });
	await profileRepo.insert([
		{ userId: local, followersVisibility: 'followers', followingVisibility: 'private', followedMessage: 'hello',
				description: 'local bio', location: 'Earth', lang: 'en-US', birthday: '2000-01-02', verifiedLinks: ['https://local.test'],
				fields: [{ name: 'key', value: 'value' }], moderationNote: 'private', pinnedPageId: pageId, publicReactions: true,
				twoFactorEnabled: true, usePasswordLessLogin: true, email: 'private@local.test' },
		{ userId: remote, followersVisibility: 'public', followingVisibility: 'private', publicReactions: true },
	]);
	await db.getRepository(MiUserSecurityKey).insert({ id: 'security-key-private', userId: local, name: 'private name', publicKey: 'private key value' });
	await db.getRepository(MiFollowing).insert({ id: id(20), followerId: follower, followeeId: local, withReplies: true, notify: 'normal' });
	await db.getRepository(MiFollowRequest).insert({ id: id(21), followerId: local, followeeId: follower });
	await db.getRepository(MiUserMemo).insert({ id: id(22), userId: follower, targetUserId: local, memo: 'follower memo' });
	await db.getRepository(MiRole).save([
		{ id: publicRole, name: 'Public', description: '', updatedAt: new Date(now), lastUsedAt: new Date(now),
				isPublic: true, asBadge: true, displayOrder: 2, policies: {
					canPublicNote: { value: false, useDefault: false, priority: 2 },
					chatAvailability: { value: 'readonly', useDefault: false, priority: 2 },
				} },
		{ id: privateRole, name: 'Private', description: '', updatedAt: new Date(now), lastUsedAt: new Date(now), isPublic: false, asBadge: true, displayOrder: 3 },
	]);
	await db.getRepository(MiRoleAssignment).insert([
		{ id: id(23), userId: local, roleId: publicRole, expiresAt: new Date(now + 1) },
		{ id: id(24), userId: local, roleId: privateRole },
	]);
	reader = createUserDetailReader(resources, database.config);
	const getRoles = async (id: string) => {
		const rows = await db.getRepository(MiRoleAssignment).findBy({ userId: id });
		const roles = await db.getRepository(MiRole).find();
		return roles.filter(role => rows.some(row => row.roleId === role.id && (row.expiresAt === null || row.expiresAt.getTime() > now)));
	};
	const fetchPerson = async (uri: string) => uri.startsWith('http://local.test/')
		? userRepo.findOneBy({ id: uri.split('/').at(-1)! })
		: userRepo.findOneBy({ uri });

	source = createPinnedUserDetail({
		config: { url: database.config.url, host: 'local.test' }, meta,
		usersRepository: userRepo, userProfilesRepository: profileRepo,
		userSecurityKeysRepository: db.getRepository(MiUserSecurityKey), userNotePiningsRepository: db.getRepository(MiUserNotePining),
		followingsRepository: db.getRepository(MiFollowing), followRequestsRepository: db.getRepository(MiFollowRequest),
		blockingsRepository: db.getRepository(MiBlocking), mutingsRepository: db.getRepository(MiMuting), renoteMutingsRepository: db.getRepository(MiRenoteMuting),
		userMemosRepository: db.getRepository(MiUserMemo),
		roleService: {
			isModerator: async (user: { id: string }) => user.id === moderator,
			getUserRoles: getRoles, getUserBadgeRoles: getRoles,
			getUserPolicies: async (userId: string) => userId === local
				? { canPublicNote: false, chatAvailability: 'readonly' }
				: { canPublicNote: true, chatAvailability: 'available' },
		},
		avatarDecorationService: { getAll: () => db.getRepository(MiAvatarDecoration).find() },
		federatedInstanceService: { federatedInstanceCache: { fetch: async (host: string) => host === 'remote.test' ? instance : null } },
		customEmojiService: { populateEmojis: (_emojis: string[], host: string | null) => host === 'remote.test' ? { party: emojiUrl } : {} },
		apPersonService: { resolvePerson: fetchPerson, fetchPerson },
		idService: { parse: (id: string) => ({ date: new Date(codec.createdAtFromId(id)) }) },
		noteEntityService: { packMany: (notes: MiNote[]) => notes.map(note => ({ id: note.id, text: note.text })) },
		pageEntityService: { pack: async (id: string, me: { id: string } | null) => {
			const page = await db.getRepository(MiPage).findOneByOrFail({ id });
			return { id, title: page.title, user: { id: page.userId }, isLiked: me ? await db.getRepository(MiPageLike).existsBy({ pageId: id, userId: me.id }) : undefined };
		} },
		isLocalUser: (user: MiUser) => user.host === null,
	});
});

afterAll(async () => {
	await resources?.close();
	await peer?.close();
	await database?.close();
});

function comparable(user: Record<string, unknown>) {
	const notes = user.pinnedNotes as { id: string; text: string }[];
	const page = user.pinnedPage as { id: string; title: string; user: { id: string }; isLiked?: boolean } | null;
	return JSON.parse(JSON.stringify({
		...user,
		pinnedNotes: notes.map(({ id, text }) => ({ id, text })),
		pinnedPage: page ? { id: page.id, title: page.title, user: { id: page.user.id }, isLiked: page.isLiked } : null,
	}));
}

test.each([
	{ name: 'anonymous local', id: local, viewer: null },
	{ name: 'follower local', id: local, viewer: follower },
	{ name: 'non-follower local', id: local, viewer: remote },
	{ name: 'moderator local', id: local, viewer: moderator },
	{ name: 'anonymous remote', id: remote, viewer: null },
	{ name: 'moderator remote', id: remote, viewer: moderator },
])('fixed UserEntityService pack matches production reader for $name', async ({ id, viewer }) => {
	const expected = await source.pack(id, viewer ? { id: viewer } : null, { schema: 'UserDetailedNotMe' });
	expect(comparable(await reader.readOne(id, viewer, now))).toEqual(comparable(expected));
});

test.each([null, follower])('fixed packMany matches logged-in and anonymous pins (%s)', async viewer => {
	const expected = await source.packMany([local, remote, missing], viewer ? { id: viewer } : null, { schema: 'UserDetailedNotMe' });
	const actual = await reader.readMany([local, remote, missing], viewer, now);
	expect(actual.map(comparable)).toEqual(expected.sort((a, b) => [local, remote].indexOf(String(a.id)) - [local, remote].indexOf(String(b.id))).map(comparable));
});

test('roles expire at equality and self sees only the common MFA and count projection', async () => {
	const view = await reader.readOne(local, local, now + 1);
	expect(view).toMatchObject({ followingCount: 9, followersCount: 7, twoFactorEnabled: true, securityKeys: true, roles: [], isSilenced: false, canChat: true });
	for (const field of ['email', 'securityKeysList', 'isFollowing', 'unreadNotificationsCount', 'moderationNote']) {
		expect(view).not.toHaveProperty(field);
	}
	await expect(reader.readOne(missing, null, now)).rejects.toThrow();
	await expect(reader.readOne(follower, null, now)).rejects.toThrow('profile');
});

test.each(['readOne', 'readMany'] as const)('%s returns after the legacy content of the pinned page has been written back', async operation => {
	const pages = resources.dataSource.getRepository(MiPage);
	const migrated = [{ type: 'textInput', inputType: 'text' }];
	await pages.update(pageId, { content: () => `'[{"type":"input","inputType":"text"}]'` });
	try {
		const [view] = operation === 'readOne' ? [await reader.readOne(local, null, now)] : await reader.readMany([local], null, now);
		expect(view.pinnedPage).toMatchObject({ id: pageId, content: migrated });
		expect((await pages.findOneByOrFail({ id: pageId })).content).toEqual(migrated);
	} finally {
		await pages.update(pageId, { content: [] });
	}
});

test('movedTo acquires a new remote actor, aliases only read persisted users, and missing movedTo is null', async () => {
	const users = resources.dataSource.getRepository(MiUser);
	const moveTo = `${peer.origin}/users/destination`;
	const neverFetch = `${peer.origin}/users/alias-online`;
	peer.respond(async req => req.path === '/users/missing' ? { status: 404, body: {} } : { body: plainActor(peer.origin, req.path.split('/').at(-1)!) });
	await users.update(remote, { movedToUri: moveTo, alsoKnownAs: [neverFetch] });
	const view = await reader.readOne(remote, null, now);
	expect(view.alsoKnownAs).toEqual([]);
	const acquired = await users.findOneByOrFail({ uri: moveTo });
	expect(await resources.dataSource.getRepository(MiUserProfile).existsBy({ userId: acquired.id })).toBe(true);
	expect(view.movedTo).toBe(acquired.id);
	expect(peer.requests.some(request => request.path === '/users/destination')).toBe(true);
	expect(peer.requests.some(request => request.path === '/users/alias-online')).toBe(false);
	expect(await users.existsBy({ uri: neverFetch })).toBe(false);
	await users.update(remote, { movedToUri: `${peer.origin}/users/missing`, alsoKnownAs: [] });
	await expect(reader.readOne(remote, null, now)).resolves.toMatchObject({ movedTo: null, alsoKnownAs: null });
});

test('movedTo acquisition rolls back the actor when profile persistence fails', async () => {
	const db = resources.dataSource;
	const users = db.getRepository(MiUser);
	const failedPath = '/users/failed-detail-registration';
	const movedToUri = peer.origin + failedPath;
	peer.respond(async req => ({ body: plainActor(peer.origin, req.path.split('/').at(-1)!) }));
	await users.update(remote, { movedToUri });
	await db.query(`CREATE FUNCTION fail_detail_registration() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN RAISE EXCEPTION 'injected detail profile failure'; END $$`);
	await db.query('CREATE TRIGGER fail_detail_registration BEFORE INSERT ON user_profile FOR EACH ROW EXECUTE FUNCTION fail_detail_registration()');
	const transactions = vi.spyOn(db, 'transaction');
	const registration = vi.spyOn(resources.actorInstanceRegistration, 'start');
	const readDetails = createUserDetailReader(resources, database.config);
	try {
		await expect(readDetails.readOne(remote, null, now)).resolves.toMatchObject({ movedTo: null });
		expect(peer.requests.some(request => request.path === failedPath)).toBe(true);
		expect(transactions).toHaveBeenCalledOnce();
		expect(await users.existsBy({ uri: movedToUri })).toBe(false);
		expect(registration).not.toHaveBeenCalled();
	} finally {
		registration.mockRestore();
		transactions.mockRestore();
		await db.query('DROP TRIGGER fail_detail_registration ON user_profile');
		await db.query('DROP FUNCTION fail_detail_registration()');
		await users.update(remote, { movedToUri: null });
	}
});

test('detail batches share queries and restrict relations and memos to the requested users', async () => {
	const db = resources.dataSource;
	const candidates = Array.from({ length: 13 }, (_, index) => ({ id: id(100 + index), username: `batch-${index}`, usernameLower: `batch-${index}` }));
	const targets = candidates.slice(0, 12);
	const related = [targets[0].id, targets[11].id, candidates[12].id];
	await db.getRepository(MiUser).insert(candidates);
	await db.getRepository(MiUserProfile).insert(candidates.map(user => ({ userId: user.id, twoFactorEnabled: related.includes(user.id) })));
	await db.getRepository(MiUserSecurityKey).insert([
		{ id: 'batch-key-first', userId: targets[0].id, name: 'key', publicKey: 'batch-first' },
		{ id: 'batch-key-second', userId: targets[0].id, name: 'key', publicKey: 'batch-second' },
		{ id: 'batch-key-disabled', userId: targets[1].id, name: 'key', publicKey: 'batch-disabled' },
		{ id: 'batch-key-unrequested', userId: candidates[12].id, name: 'key', publicKey: 'batch-unrequested' },
	]);
	await db.getRepository(MiRoleAssignment).insert([
		{ id: id(114), roleId: publicRole, userId: targets[0].id },
		{ id: id(115), roleId: publicRole, userId: targets.at(-1)!.id },
	]);
	const edges = related.flatMap(target => [[moderator, target], [target, moderator]]);
	await db.getRepository(MiFollowing).insert(edges.map(([followerId, followeeId], index) => ({ id: id(430 + index), followerId, followeeId })));
	await db.getRepository(MiFollowRequest).insert(edges.map(([followerId, followeeId], index) => ({ id: id(440 + index), followerId, followeeId })));
	await db.getRepository(MiBlocking).insert(edges.map(([blockerId, blockeeId], index) => ({ id: id(450 + index), blockerId, blockeeId })));
	await db.getRepository(MiMuting).insert(related.map((muteeId, index) => ({ id: id(460 + index), muterId: moderator, muteeId })));
	await db.getRepository(MiRenoteMuting).insert(related.map((muteeId, index) => ({ id: id(470 + index), muterId: moderator, muteeId })));
	await db.getRepository(MiUserMemo).insert([
		...related.map((targetUserId, index) => ({ id: id(480 + index), userId: moderator, targetUserId, memo: `memo-${index}` })),
		{ id: id(483), userId: follower, targetUserId: targets[1].id, memo: 'another viewer' },
	]);
	const queries = vi.spyOn(db.logger, 'logQuery');
	try {
		for (const page of [targets.slice(0, 1), targets.slice(0, 2), targets]) {
			queries.mockClear();
			const ids = page.map(user => user.id);
			const views = ids.length === 1 ? [await reader.readOne(ids[0], moderator, now)] : await reader.readMany(ids, moderator, now);
			expect(views.map(view => view.id)).toEqual(ids);
			expect(views.map(view => view.roles.map(role => role.id))).toEqual(ids.map(id => id === targets[0].id || id === targets.at(-1)!.id ? [publicRole] : []));
			expect(views.map(view => view.memo)).toEqual(ids.map(id => related.includes(id) ? `memo-${related.indexOf(id)}` : null));
			for (const view of views) {
				const hasRelation = related.includes(view.id);
				expect(view).toMatchObject({
					isFollowing: hasRelation, isFollowed: hasRelation,
					hasPendingFollowRequestFromYou: hasRelation, hasPendingFollowRequestToYou: hasRelation,
					isBlocking: hasRelation, isBlocked: hasRelation, isMuted: hasRelation, isRenoteMuted: hasRelation,
					twoFactorEnabled: hasRelation, securityKeys: view.id === targets[0].id,
				});
			}
			for (const table of ['user', 'meta', 'role', 'role_assignment']) {
				const reads = queries.mock.calls.filter(([sql]) => sql.includes(`FROM "${table}"`));
				expect(reads, table).toHaveLength(table === 'user' && ids.length === 1 ? 2 : 1);
				if (table === 'role_assignment') {
					expect(reads[0][1]).toEqual([[...ids, moderator]]);
				}
			}
			const keyReads = queries.mock.calls.filter(([sql]) => sql.includes('FROM "user_security_key"'));
			expect(keyReads).toHaveLength(1);
			expect(keyReads[0][0]).toMatch(/SELECT DISTINCT .*"userId".*= ANY/);
			const expectedKeyOwners = ids.filter(id => related.includes(id));
			const keyParameters = keyReads[0][1];
			expect(keyParameters).toEqual([expect.arrayContaining(expectedKeyOwners)]);
			expect(Array.isArray(keyParameters) ? keyParameters[0] : undefined).toHaveLength(expectedKeyOwners.length);
			for (const [table, expectedCount] of [['following', 2], ['follow_request', 2], ['blocking', 2], ['muting', 1], ['renote_muting', 1], ['user_memo', 1]] as const) {
				const reads = queries.mock.calls.filter(([sql]) => sql.includes(`FROM "${table}"`));
				expect(reads, table).toHaveLength(expectedCount);
				for (const [sql, parameters] of reads) {
					expect(sql).toMatch(/= ANY/);
					expect(parameters).toEqual([moderator, ids]);
				}
			}
		}
		queries.mockClear();
		const batchMemos = await createUserMemoReader(db.manager).readMany(moderator, [targets[0].id, targets[1].id]);
		expect([...batchMemos]).toEqual([[targets[0].id, 'memo-0']]);
		const relationReader = createUserRelationStore(db.manager).reader;
		const flatten = ({ following, ...rest }: Awaited<ReturnType<typeof relationReader.read>>) => ({
			...rest, following: following.map(row => row.followeeId),
		});
		const filtered = flatten(await relationReader.read(moderator, [targets[0].id, targets[1].id]));
		expect(Object.values(filtered)).toEqual(Array.from({ length: 8 }, () => [targets[0].id]));
		const legacy = flatten(await relationReader.read(moderator));
		for (const ids of Object.values(legacy)) {
			expect([...ids].sort()).toEqual([...related].sort());
		}
		queries.mockClear();
		await expect(reader.readOne(targets[0].id, null, now)).resolves.toMatchObject({ memo: null });
		expect(queries.mock.calls.some(([sql]) => sql.includes('FROM "user_memo"') || sql.includes('FROM "user_security_key"'))).toBe(false);
		queries.mockClear();
		const ordinaryView = await reader.readOne(targets[0].id, follower, now);
		expect(ordinaryView).not.toHaveProperty('securityKeys');
		expect(queries.mock.calls.some(([sql]) => sql.includes('FROM "user_security_key"'))).toBe(false);
		queries.mockClear();
		const selfView = await reader.readMany([targets[0].id, targets[11].id], targets[0].id, now);
		expect(selfView[0]).toMatchObject({ twoFactorEnabled: true, securityKeys: true });
		expect(selfView[1]).not.toHaveProperty('securityKeys');
		const keyReads = queries.mock.calls.filter(([sql]) => sql.includes('FROM "user_security_key"'));
		expect(keyReads).toHaveLength(1);
		expect(keyReads[0][1]).toEqual([[targets[0].id]]);
	} finally {
		queries.mockRestore();
	}
});

test('fixed Note packMany hints govern reactions of pinned roots and nested quotes', async () => {
	const db = resources.dataSource;
	const owner = id(120);
	const recent = codec.newId(now - 500);
	const [old, quote, nested, recorded] = [121, 122, 123, 124].map(index => codec.newId(now - 10000 + index));
	const noteRepo = db.getRepository(MiNote);
	const reactionRepo = db.getRepository(MiNoteReaction);
	const pins = db.getRepository(MiUserNotePining);
	await db.getRepository(MiUser).insert({ id: owner, username: 'reaction-pins', usernameLower: 'reaction-pins' });
	await db.getRepository(MiUserProfile).insert({ userId: owner });
	await db.getRepository(MiMeta).update({ id: 'singleton' }, { enableReactionsBuffering: true });
	const note = { userId: owner, visibility: 'public' as const, reactions: { '👍': 1 }, reactionAndUserPairCache: [`${follower}/👍`] };
	await noteRepo.insert([
		{ ...note, id: nested, text: 'quote target' },
		{ ...note, id: recent, text: 'recent' },
		{ ...note, id: old, text: 'old' },
		{ ...note, id: recorded, text: 'database', reactionAndUserPairCache: [] },
		{ id: quote, text: 'quote', userId: owner, renoteId: nested, renoteUserId: owner, visibility: 'public' },
	]);
	await reactionRepo.insert({ id: id(125), userId: follower, noteId: recorded, reaction: '👍' });
	const sortedRoots = [quote, recorded, old, recent];
	await pins.insert(sortedRoots.map((noteId, index) => ({ id: id(132 - index), userId: owner, noteId })));
	const pending = new Map<string, { pairs: string[][]; deltas: Record<string, number> }>([
		[old, { pairs: [[follower, '❤']], deltas: { '❤': 1, '👍': -1 } }],
		[nested, { pairs: [[follower, '😆']], deltas: { '😆': 1, '👍': -1 } }],
	]);
	for (const [noteId, { pairs, deltas }] of pending) {
		await resources.reactionsRedis.hset(`reactionsBufferDeltas:${noteId}`, deltas);
		await resources.reactionsRedis.zadd(`reactionsBufferPairs:${noteId}`, 1, pairs[0].join('/'));
	}
	type Hints = { myReactions: Map<string, string>; bufferedReactions: typeof pending };
	const mergeReactions = (stored: MiNote['reactions'], deltas: Record<string, number>) => {
		const merged = { ...stored };
		for (const [reaction, delta] of Object.entries(deltas)) {
			merged[reaction] = (merged[reaction] ?? 0) + delta;
		}
		return merged;
	};
	const upstream = createPinnedNoteHints({
		meta: { enableReactionsBuffering: true },
		idService: { gen: codec.newId },
		reactionsBufferingService: { getMany: async (ids: string[]) => new Map(ids.flatMap(id => pending.has(id) ? [[id, pending.get(id)!]] : [])), mergeReactions },
		customEmojiService: { prefetchEmojis: async () => {} },
		userEntityService: { packMany: async () => [] },
		aggregateNoteEmojis: () => [],
		noteReactionsRepository: reactionRepo,
		async pack(this: { populateMyReaction(note: MiNote, viewerId: string, hints: Hints): Promise<string | undefined> },
			note: MiNote, viewer: { id: string }, options: { _hint_: Hints }): Promise<unknown> {
			const hints = options._hint_;
			const reactions = mergeReactions(note.reactions, hints.bufferedReactions.get(note.id)?.deltas ?? {});
			const reactionCount = Object.values(reactions).reduce((sum, count) => sum + count, 0);
			return {
				id: note.id, reactionCount,
				myReaction: await this.populateMyReaction(note, viewer.id, hints),
				renote: note.renoteId ? await upstreamPack(await noteRepo.findOneByOrFail({ id: note.renoteId }), viewer, options) : undefined,
			};
		},
		reactionService: { convertLegacyReaction: (value: string) => value },
	}, now);
	const upstreamPack = (upstream as unknown as { pack: (note: MiNote, viewer: { id: string }, options: { _hint_: Hints }) => Promise<unknown> }).pack.bind(upstream);
	type ReactionView = { id: string; reactionCount: number; myReaction?: string; renote?: ReactionView };
	const project = (note: ReactionView): ReactionView => ({
		id: note.id, reactionCount: note.reactionCount, myReaction: note.myReaction, renote: note.renote ? project(note.renote) : undefined,
	});
	try {
		for (const roots of [sortedRoots, [nested, ...sortedRoots]]) {
			const rows = await Promise.all(roots.map(id => noteRepo.findOneByOrFail({ id })));
			const source = await upstream.packMany(rows, { id: follower }, { detail: true });
			const actual = await reader.readOne(owner, follower, now);
			expect(actual.pinnedNotes.map(row => project(row as ReactionView))).toEqual(source);
			if (roots === sortedRoots) {
				expect(actual.pinnedNotes[0].renote).toMatchObject({ id: nested, reactionCount: 1 });
				expect(actual.pinnedNotes[0].renote).not.toHaveProperty('myReaction');
				expect(actual.pinnedNotes[3]).not.toHaveProperty('myReaction');
				const key = `reactionsBufferDeltas:${nested}`;
				await resources.reactionsRedis.set(key, 'not a hash');
				await expect(reader.readOne(owner, follower, now)).resolves.toEqual(actual);
				await resources.reactionsRedis.del(key);
				await resources.reactionsRedis.hset(key, pending.get(nested)!.deltas);
				await pins.insert({ id: id(133), userId: owner, noteId: nested });
			} else {
				await resources.reactionsRedis.set(`reactionsBufferDeltas:${nested}`, 'not a hash');
				await expect(reader.readOne(owner, follower, now)).rejects.toThrow('NOTE_REACTIONS_UNAVAILABLE');
			}
		}
	} finally {
		await db.getRepository(MiMeta).update({ id: 'singleton' }, { enableReactionsBuffering: false });
		await resources.reactionsRedis.del(...[old, nested].flatMap(id => [`reactionsBufferDeltas:${id}`, `reactionsBufferPairs:${id}`]));
	}
});

test('a persisted 64-deep pin works and a 65-deep pin fails the whole detail read', async () => {
	const db = resources.dataSource;
	const owner = id(140);
	const chain = Array.from({ length: 65 }, (_, index) => codec.newId(now - 20000 + index));
	await db.getRepository(MiUser).insert({ id: owner, username: 'deep-pins', usernameLower: 'deep-pins' });
	await db.getRepository(MiUserProfile).insert({ userId: owner });
	await db.getRepository(MiNote).insert(chain.map((id, index) => ({
		id,
		userId: owner,
		visibility: 'public',
		text: `note ${index}`,
		...(index > 0 ? { renoteId: chain[index - 1], renoteUserId: owner } : {}),
	})));
	const pins = db.getRepository(MiUserNotePining);
	const pinId = id(141);
	await pins.insert({ id: pinId, userId: owner, noteId: chain[63] });
	const atLimit = await reader.readOne(owner, follower, now);
	const visibleIds: string[] = [];
	for (let note = atLimit.pinnedNotes[0]; note; note = note.renote as typeof note) {
		visibleIds.push(String(note.id));
	}
	expect(visibleIds).toEqual(chain.slice(0, 64).reverse());
	await pins.update(pinId, { noteId: chain[64] });
	await expect(reader.readOne(owner, follower, now)).rejects.toThrow('NOTE_READ_BUDGET');
	await expect(reader.readMany([local, owner], follower, now)).rejects.toThrow('NOTE_READ_BUDGET');
});

test('separately valid roots still pack when their combined graph exceeds the Note limit', async () => {
	const db = resources.dataSource;
	const owner = id(142);
	const notes = Array.from({ length: 257 }, (_, index) => ({
		id: codec.newId(now - 30000 + index), userId: owner, text: `pin ${index}`, visibility: 'public' as const,
	}));
	await db.getRepository(MiUser).insert({ id: owner, username: 'many-pins', usernameLower: 'many-pins' });
	await db.getRepository(MiUserProfile).insert({ userId: owner });
	await db.getRepository(MiNote).insert(notes);
	await db.getRepository(MiNote).update(notes[255].id, { renoteId: notes[0].id, renoteUserId: owner });
	const pins = db.getRepository(MiUserNotePining);
	const rows = notes.map((note, index) => ({ id: id(150 + index), userId: owner, noteId: note.id }));
	await pins.insert(rows.slice(0, 256));
	await expect(reader.readOne(owner, follower, now)).resolves.toMatchObject({ pinnedNoteIds: rows.slice(0, 256).reverse().map(pin => pin.noteId) });
	await pins.insert(rows[256]);
	const reaction = ':party@remote.test:';
	const deltasKey = `reactionsBufferDeltas:${notes[0].id}`;
	const pairsKey = `reactionsBufferPairs:${notes[0].id}`;
	await db.getRepository(MiMeta).update({ id: 'singleton' }, { enableReactionsBuffering: true });
	try {
		await resources.reactionsRedis.hset(deltasKey, reaction, 1);
		await resources.reactionsRedis.zadd(pairsKey, 1, `${follower}/${reaction}`);
		const result = await reader.readOne(owner, follower, now);
		expect(result.pinnedNoteIds).toEqual(rows.reverse().map(pin => pin.noteId));
		const direct = result.pinnedNotes.find(note => note.id === notes[0].id);
		const quoted = result.pinnedNotes.find(note => note.id === notes[255].id)?.renote;
		const expected = {
			id: notes[0].id,
			myReaction: reaction,
			reactions: { [reaction]: 1 },
			reactionEmojis: { 'party@remote.test': 'https://remote.test/party.png' },
		};
		expect(direct).toMatchObject(expected);
		expect(quoted).toMatchObject(expected);
	} finally {
		await resources.reactionsRedis.del(deltasKey, pairsKey);
		await db.getRepository(MiMeta).update({ id: 'singleton' }, { enableReactionsBuffering: false });
	}
});
