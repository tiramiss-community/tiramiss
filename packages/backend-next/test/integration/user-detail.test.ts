/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterAll, beforeAll, expect, test } from 'vitest';
import {
	MiAvatarDecoration, MiBlocking, MiEmoji, MiFollowing, MiFollowRequest, MiInstance, MiMeta, MiMuting, MiNote,
	MiPage, MiPageLike, MiRenoteMuting, MiRole, MiRoleAssignment, MiUser, MiUserMemo, MiUserNotePining, MiUserProfile, MiUserSecurityKey,
} from 'backend-upstream/entities';
import { createUserDetailReader } from '../../src/composition/user-detail.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { assertMigrationsApplied } from '../../src/platform/database/check-migrations.js';
import { assertSchemaMatches } from '../../src/platform/database/check-schema.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { createTestLogger } from '../helpers/logger.js';
import { plainActor, startRemotePeer } from '../helpers/remote-peer.js';
import { createTestDatabase } from '../helpers/database.js';
import { createPinnedUserDetail } from '../helpers/pinned-user-detail.js';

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
	await db.getRepository(MiRole).insert([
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
	await reader?.idle();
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

test('movedTo acquires a new remote actor, aliases only read persisted users, and missing movedTo is null', async () => {
	const users = resources.dataSource.getRepository(MiUser);
	const moveTo = `${peer.origin}/users/destination`;
	const neverFetch = `${peer.origin}/users/alias-online`;
	peer.respond(async req => req.path === '/users/missing' ? { status: 404, body: {} } : { body: plainActor(peer.origin, req.path.split('/').at(-1)!) });
	await users.update(remote, { movedToUri: moveTo, alsoKnownAs: [neverFetch] });
	const view = await reader.readOne(remote, null, now);
	expect(view.alsoKnownAs).toEqual([]);
	const acquired = await users.findOneByOrFail({ uri: moveTo });
	expect(view.movedTo).toBe(acquired.id);
	expect(peer.requests.some(request => request.path === '/users/destination')).toBe(true);
	expect(peer.requests.some(request => request.path === '/users/alias-online')).toBe(false);
	expect(await users.existsBy({ uri: neverFetch })).toBe(false);
	await users.update(remote, { movedToUri: `${peer.origin}/users/missing`, alsoKnownAs: [] });
	await expect(reader.readOne(remote, null, now)).resolves.toMatchObject({ movedTo: null, alsoKnownAs: null });
});
