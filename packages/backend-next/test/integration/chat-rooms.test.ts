/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { MiAccessToken, MiChatMessage, MiChatRoom, MiChatRoomInvitation, MiChatRoomMembership, MiMeta, MiModerationLog, MiRole, MiRoleAssignment, MiUser } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { assertMigrationsApplied } from '../../src/platform/database/check-migrations.js';
import { assertSchemaMatches } from '../../src/platform/database/check-schema.js';
import { createTestLogger } from '../helpers/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { chatRoomOperations, loadPinnedChatRooms } from '../helpers/pinned-chat-rooms.js';
import { createTestDatabase } from '../helpers/database.js';
import type { RuntimeConfig } from '../../src/config/types.js';
import type { Server } from 'node:http';

const pinned = loadPinnedChatRooms();
const ids = createIdCodec('aidx');
const time = Date.parse('2026-12-01T00:00:00Z');
const tokens = {
	owner: 'owner00000000000', member: 'member0000000000', invitee: 'invitee000000000', stranger: 'stranger00000000',
	mod: 'mod0000000000000', moved: 'moved00000000000', suspended: 'suspended0000000', limited: 'limited000000000',
};

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let url: string;
const rooms = () => resources.dataSource.getRepository(MiChatRoom);
const memberships = () => resources.dataSource.getRepository(MiChatRoomMembership);
const invitations = () => resources.dataSource.getRepository(MiChatRoomInvitation);
const messages = () => resources.dataSource.getRepository(MiChatMessage);
const audit = () => resources.dataSource.getRepository(MiModerationLog);
const auditFailures: unknown[] = [];
const unread = (userId: string, roomId: string) => `newRoomChatMessageExists:${userId}:${roomId}`;
const inbox = (userId: string) => `newChatMessagesExists:${userId}`;

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createTestLogger('chat-rooms', line => {
		const entry = JSON.parse(line);
		if (entry.event === 'chat.room-delete-audit-failed') {
			auditFailures.push(entry);
		}
	}));
	await resources.dataSource.getRepository(MiUser).insert(Object.entries(tokens).map(([id, token]) => ({
		id, username: id, usernameLower: id, token, movedToUri: id === 'moved' ? 'https://example.org/users/moved' : null,
		isSuspended: id === 'suspended',
	})));
	const roles = resources.dataSource.getRepository(MiRole);
	await roles.insert([
		{ id: 'modrole', name: 'Moderator badge', description: '', updatedAt: new Date(), lastUsedAt: new Date(), isModerator: true },
		{ id: 'hiddenbadge', name: 'Private badge', description: '', updatedAt: new Date(), lastUsedAt: new Date(), asBadge: true, isPublic: false },
	]);
	await resources.dataSource.getRepository(MiRoleAssignment).insert([
		{ id: 'modassign', userId: 'mod', roleId: 'modrole' },
		{ id: 'badgeassign', userId: 'owner', roleId: 'hiddenbadge' },
	]);
	await resources.dataSource.getRepository(MiAccessToken).insert([
		{ id: 'writechat', userId: 'owner', token: 'write-chat-test', hash: 'write-chat-test', permission: ['write:chat'] },
		{ id: 'readchat', userId: 'owner', token: 'read-chat-test', hash: 'read-chat-test', permission: ['read:chat'] },
		{ id: 'movedreadchat', userId: 'moved', token: 'moved-read-test', hash: 'moved-read-test', permission: ['read:chat'] },
	]);
	app = createProductionApp(database.config);
	server = await listenHttp(app, { port: 0 });
	url = serverUrl(server);
});

function createProductionApp(config: RuntimeConfig) {
	const env = process.env.NODE_ENV;
	try {
		process.env.NODE_ENV = 'production';
		return createBackendHttpApp(resources, config);
	} finally {
		process.env.NODE_ENV = env;
	}
}

function serverUrl(listener: Server) {
	return `http://127.0.0.1:${(listener.address() as { port: number }).port}`;
}

afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	if (app) {
		await drainHttpAppWork(app);
	}
	await resources?.close();
	await database?.close();
});

type Operation = typeof chatRoomOperations[number];

function call(operation: Operation, input: object, token: string | null = tokens.owner, method = 'POST') {
	return fetch(`${url}/api/chat/rooms/${operation}`, {
		method,
		headers: { 'Content-Type': 'application/json' },
		...(method === 'POST' ? { body: JSON.stringify({ i: token, ...input }) } : {}),
	});
}

function oracle(id: string) {
	const moderationLogService = { log: vi.fn<(actor: { id: string }, type: string, info: { roomId: string; room: MiChatRoom & { owner: MiUser } }) => void>() };
	const ownerView = (user: string | { id: string }, viewer?: { id: string }) => {
		const userId = typeof user === 'string' ? user : user.id;
		return {
			id: userId, name: null, username: userId, host: null, avatarUrl: `${database.config.url}/identicon/${userId}@example.test`,
			avatarBlurhash: null, avatarDecorations: [], isBot: false, isCat: false, emojis: {}, onlineStatus: 'unknown',
			badgeRoles: userId === 'owner' && viewer?.id === 'mod' ? [{ name: 'Private badge', iconUrl: null, displayOrder: 0 }] : [],
		};
	};
	const idService = { gen: (at?: number) => at === undefined ? id : ids.newId(at), parse: (value: string) => ({ date: new Date(ids.createdAtFromId(value)) }) };
	const repository = rooms();
	const repositories = {
		chatRoomsRepository: Object.assign(repository, {
			async insertOne(room: MiChatRoom) {
				await repository.insert(room);
				return repository.findOneByOrFail({ id: room.id });
			},
		}),
		chatRoomMembershipsRepository: memberships(),
		chatRoomInvitationsRepository: invitations(),
	};
	const context = {
		chatService: {
			...pinned.service, ...repositories, idService, moderationLogService, redisClient: resources.redis,
			queryService: { ...pinned.query, idService },
			roleService: {
				isModerator: ({ id: userId }: { id: string }) => userId === 'mod',
				getUserPolicies: () => ({ chatAvailability: 'available' }),
			},
		},
		chatEntityService: {
			...pinned.entity, ...repositories, idService,
			userEntityService: {
				pack: ownerView,
				packMany: (users: (string | { id: string })[], viewer?: { id: string }) => Promise.resolve(users.map(user => ownerView(user, viewer))),
			},
		},
		idService,
	};
	return {
		moderationLogService,
		async call(operation: Operation, input: object, userId = 'owner') {
			const endpoint = pinned.endpoints[operation];
			const params = structuredClone(input);
			expect(endpoint.validate(params)).toBe(true);
			return endpoint.run.call(context, params, { id: userId });
		},
	};
}

function expectedRoomAudit([actor, type, info]: Parameters<ReturnType<typeof oracle>['moderationLogService']['log']>) {
	const { owner, ...savedRoom } = info.room;
	const { id, username, host } = owner;
	return { actorId: actor.id, type, info: { ...info, room: { ...savedRoom, owner: { id, username, host } } } };
}

async function assertRoomError(operation: 'show' | 'update' | 'delete', roomId: string, viewer: keyof typeof tokens) {
	const input = { roomId, name: 'mutated' };
	const expected = pinned.endpoints[operation].meta.errors.noSuchRoom;
	await expect(oracle(roomId).call(operation, input, viewer)).rejects.toMatchObject(expected);
	const response = await call(operation, input, tokens[viewer]);
	expect(response.status).toBe(400);
	expect(await response.json()).toEqual({ error: { ...expected, kind: 'client' } });
}

test('synchronized chat tables match the applied upstream schema', async () => {
	await assertMigrationsApplied(database.config.database);
	await assertSchemaMatches(database.config.database);
});

test('HTTP create, show, update, and owned match fixed endpoint and service output for stored rooms', async () => {
	const response = await call('create', { name: 'room' }, 'write-chat-test');
	expect(response.status, await response.clone().text()).toBe(200);
	const created = await response.json();
	expect(created).toMatchObject({ ownerId: 'owner', name: 'room', description: '', isMuted: false, invitationExists: false });
	const saved = await rooms().findOneByOrFail({ id: created.id });
	expect(saved).toMatchObject({ id: created.id, ownerId: 'owner', name: 'room', description: '', isArchived: false });
	expect(await memberships().countBy({ roomId: created.id })).toBe(0);
	await rooms().delete(created.id);
	const source = oracle(created.id);
	expect(created).toEqual(await source.call('create', { name: 'room' }));
	expect(await rooms().findOneByOrFail({ id: created.id })).toEqual(saved);

	const input = { roomId: created.id };
	const shown = await call('show', input, 'read-chat-test');
	expect(shown.status).toBe(200);
	expect(await shown.json()).toEqual(await source.call('show', input));
	const changed = { ...input, description: 'changed' };
	const updated = await call('update', changed);
	expect(updated.status).toBe(200);
	const updatedRow = await rooms().findOneByOrFail({ id: created.id });
	expect(updatedRow).toEqual({ ...saved, description: changed.description });

	await rooms().update(created.id, { description: saved.description });
	expect(await rooms().findOneByOrFail({ id: created.id })).toEqual(saved);
	expect(await updated.json()).toEqual(await source.call('update', changed));
	expect(await rooms().findOneByOrFail({ id: created.id })).toEqual(updatedRow);
	expect(await (await call('show', input)).json()).toEqual(await source.call('show', input));
	expect(await (await call('owned', {})).json()).toEqual(await source.call('owned', {}));
	expect(await (await call('owned', {}, tokens.stranger)).json()).toEqual([]);
	expect(await (await call('update', input)).json()).toMatchObject({ error: { code: 'INTERNAL_ERROR', info: { e: { code: 'UpdateValuesMissingError' } } } });
	await expect(source.call('update', input)).rejects.toHaveProperty('name', 'UpdateValuesMissingError');
});

test('owned applies independent ID and date cursors, exclusive bounds and owner filtering', async () => {
	const [first, middle, last, foreign] = [0, 100, 200, 300].map(offset => ids.newId(time + offset));
	await rooms().insert([first, middle, last, foreign].map(id => ({ id, ownerId: id === foreign ? 'member' : 'stranger', name: id })));
	const source = oracle(first);
	for (const [input, expected] of [
		[{}, [last, middle, first]],
		[{ sinceId: first, limit: 1 }, [middle]],
		[{ sinceId: first, untilId: last }, [middle]],
		[{ sinceId: first, untilDate: time + 150 }, [middle]],
		[{ sinceDate: time + 50, untilId: last }, [middle]],
		[{ untilId: last, untilDate: time - 100, limit: 1 }, [middle]],
		[{ sinceDate: 0, untilDate: 0 }, [last, middle, first]],
	] as const) {
		const response = await call('owned', input, tokens.stranger);
		expect(response.status).toBe(200);
		const result = await response.json();
		expect(result.map((room: { id: string }) => room.id)).toEqual(expected);
		expect(result).toEqual(await source.call('owned', input, 'stranger'));
	}
});

test('show uses viewer membership, mute and even ignored invitations, and distinguishes moderator view from owner updates', async () => {
	const roomId = ids.newId(time);
	await rooms().insert({ id: roomId, ownerId: 'owner', name: 'Private room', isArchived: true });
	await memberships().insert({ id: 'showmember', roomId, userId: 'member', isMuted: true });
	await invitations().insert({ id: 'showinvite', roomId, userId: 'invitee', ignored: true });
	const source = oracle(roomId);
	for (const viewer of ['owner', 'member', 'invitee', 'mod'] as const) {
		const response = await call('show', { roomId }, tokens[viewer]);
		expect(response.status).toBe(200);
		const result = await response.json();
		expect(result).toEqual(await source.call('show', { roomId }, viewer));
		expect(result).toMatchObject({ isMuted: viewer === 'member', invitationExists: viewer === 'invitee' });
	}
	await assertRoomError('show', roomId, 'stranger');
	await assertRoomError('update', roomId, 'member');
	await assertRoomError('update', roomId, 'mod');
	const auditCount = await audit().count();
	await assertRoomError('delete', roomId, 'invitee');
	for (const operation of ['show', 'update', 'delete'] as const) {
		await assertRoomError(operation, 'absent', 'owner');
	}
	await drainHttpAppWork(app);
	expect(await audit().count()).toBe(auditCount);
	expect(await rooms().existsBy({ id: roomId })).toBe(true);
	expect(await memberships().existsBy({ id: 'showmember' })).toBe(true);
	expect(await invitations().existsBy({ id: 'showinvite' })).toBe(true);
});

test('moderator delete cascades related rows, clears only member and owner unread state, and records the snapshot', async () => {
	const roomId = ids.newId(time);
	const ownerId = 'roomowner';
	await resources.dataSource.getRepository(MiUser).insert({ id: ownerId, username: 'room_author', usernameLower: 'room_author' });

	async function seed() {
		await rooms().insert({ id: roomId, ownerId, name: 'Moderated room', description: 'description', isArchived: true });
		await invitations().insert({ id: 'deleteinvite', roomId, userId: 'invitee' });
		await memberships().insert({ id: 'deletemember', roomId, userId: 'member', isMuted: true });
		await messages().insert({ id: 'deletemessage', toRoomId: roomId, fromUserId: ownerId, text: 'room message' });
		for (const userId of ['member', ownerId, 'invitee']) {
			await resources.redis.set(unread(userId, roomId), '1');
			await resources.redis.sadd(inbox(userId), `room:${roomId}`, 'room:other');
		}
	}

	async function state() {
		return {
			room: await rooms().countBy({ id: roomId }),
			members: await memberships().countBy({ roomId }),
			invites: await invitations().countBy({ roomId }),
			messages: await messages().countBy({ toRoomId: roomId }),
			unread: await Promise.all(['member', ownerId, 'invitee'].map(async userId => ({
				flag: await resources.redis.get(unread(userId, roomId)), rooms: (await resources.redis.smembers(inbox(userId))).sort(),
			}))),
		};
	}

	await seed();
	const source = oracle(roomId);
	expect(await source.call('delete', { roomId }, 'mod')).toBeUndefined();
	const expected = await state();
	await seed();
	const response = await call('delete', { roomId }, tokens.mod);
	expect(response.status, await response.clone().text()).toBe(204);
	expect(await response.text()).toBe('');
	expect(await state()).toEqual(expected);
	expect(expected).toEqual({
		room: 0, members: 0, invites: 0, messages: 0,
		unread: [
			{ flag: null, rooms: ['room:other'] },
			{ flag: null, rooms: ['room:other'] },
			{ flag: '1', rooms: [`room:${roomId}`, 'room:other'].sort() },
		],
	});
	await drainHttpAppWork(app);
	expect(source.moderationLogService.log).toHaveBeenCalledTimes(1);
	const logs = await audit().find();
	expect(logs.map(log => ({ actorId: log.userId, type: log.type, info: log.info }))).toStrictEqual(
		source.moderationLogService.log.mock.calls.map(expectedRoomAudit),
	);
	expect(await (await call('show', { roomId })).json()).toHaveProperty('error.code', 'NO_SUCH_ROOM');
});

test('owner delete succeeds without an audit and a moderator deleting their own room still records one', async () => {
	for (const ownerId of ['owner', 'mod'] as const) {
		const roomId = ids.newId(time);
		const row = { id: roomId, ownerId, name: 'Own room' };
		const source = oracle(roomId);
		await rooms().insert(row);
		await expect(source.call('delete', { roomId }, ownerId)).resolves.toBeUndefined();
		expect(await rooms().existsBy({ id: roomId })).toBe(false);

		await rooms().insert(row);
		const previousLogs = await audit().find();
		expect((await call('delete', { roomId }, tokens[ownerId])).status).toBe(204);
		await drainHttpAppWork(app);
		expect(await rooms().existsBy({ id: roomId })).toBe(false);
		const newLogs = (await audit().find()).filter(log => !previousLogs.some(previous => previous.id === log.id));
		expect(source.moderationLogService.log).toHaveBeenCalledTimes(ownerId === 'mod' ? 1 : 0);
		expect(newLogs.map(log => ({ actorId: log.userId, type: log.type, info: log.info }))).toStrictEqual(
			source.moderationLogService.log.mock.calls.map(expectedRoomAudit),
		);
	}
});

test('HTTP authentication, scope, moved and invalid input gates preserve endpoint precedence', async () => {
	for (const operation of chatRoomOperations) {
		const read = pinned.endpoints[operation].meta.kind === 'read:chat';
		expect(pinned.endpoints[operation].meta.requireCredential).toBe(true);
		expect((await call(operation, {}, null)).status).toBe(401);
		expect((await call(operation, {}, tokens.owner, 'GET')).status).toBe(405);
		const wrongScope = await call(operation, {}, read ? 'write-chat-test' : 'read-chat-test');
		expect(wrongScope.status).toBe(403);
		expect(await wrongScope.json()).toHaveProperty('error.code', 'PERMISSION_DENIED');
		const suspended = await call(operation, {}, tokens.suspended);
		expect(suspended.status).toBe(403);
		expect(await suspended.json()).toHaveProperty('error.code', 'YOUR_ACCOUNT_SUSPENDED');
	}
	expect(pinned.endpoints.create.meta.prohibitMoved).toBe(true);
	expect(await (await call('create', {}, 'moved-read-test')).json()).toHaveProperty('error.code', 'YOUR_ACCOUNT_MOVED');
	expect(await (await call('update', { roomId: 'missing', name: '' }, tokens.moved)).json()).toHaveProperty('error.code', 'NO_SUCH_ROOM');
	for (const [operation, input] of [
		['create', { name: 'x'.repeat(257) }],
		['create', { name: '', description: 'x'.repeat(1025) }],
		['update', { roomId: 'invalid-id' }],
		['delete', { roomId: null }],
		['show', {}],
		['owned', { limit: 0 }],
		['owned', { sinceDate: '123' }],
	] as const) {
		expect(pinned.endpoints[operation].validate(structuredClone(input))).toBe(false);
		const response = await call(operation, input);
		expect(response.status).toBe(400);
		expect(await response.json()).toHaveProperty('error.code', 'INVALID_PARAM');
	}
});

test('create uses the fixed one-day room quota and a policy denial reaches the generic internal error', async () => {
	expect(pinned.endpoints.create.meta.limit).toEqual({ duration: 86400000, max: 10 });
	for (let i = 0; i < 10; i++) {
		expect((await call('create', { name: '' }, tokens.limited)).status).toBe(200);
	}
	const limited = await call('create', { name: '' }, tokens.limited);
	expect(limited.status).toBe(429);
	expect(await limited.json()).toHaveProperty('error.code', 'RATE_LIMIT_EXCEEDED');
	const meta = resources.dataSource.getRepository(MiMeta);
	const row = await meta.findOneByOrFail({});
	try {
		await resources.dataSource.query('UPDATE meta SET policies = $1 WHERE id = $2', [{ ...row.policies, chatAvailability: 'readonly' }, row.id]);
		expect((await call('owned', {})).status).toBe(200);
		const readonly = await call('create', { name: 'denied' });
		expect(readonly.status).toBe(500);
		expect(await readonly.json()).toHaveProperty('error.info.e.message', 'ROLE_PERMISSION_DENIED');
		await resources.dataSource.query('UPDATE meta SET policies = $1 WHERE id = $2', [{ ...row.policies, chatAvailability: 'unavailable' }, row.id]);
		const blocked = await call('show', { roomId: 'absent' });
		expect(blocked.status).toBe(500);
		expect(await blocked.json()).toHaveProperty('error.info.e.message', 'ROLE_PERMISSION_DENIED');
		expect((await call('show', { roomId: null })).status).toBe(400);
	} finally {
		await meta.update(row.id, { policies: row.policies });
	}
});

test('a rejected database deletion leaves the room and members, while audit failure leaves success intact', async () => {
	const [roomId, auditFailureRoom] = [ids.newId(time), ids.newId(time)];
	const ds = resources.dataSource;
	await rooms().insert([
		{ id: roomId, ownerId: 'owner', name: 'Delete failure' },
		{ id: auditFailureRoom, ownerId: 'owner', name: 'Audit failure' },
	]);
	await memberships().insert({ id: 'failuremember', roomId, userId: 'member' });
	await resources.redis.set(unread('member', roomId), '1');
	await resources.redis.sadd(inbox('member'), `room:${roomId}`);
	const before = await audit().countBy({ type: 'deleteChatRoom' });
	await ds.query(`
		CREATE FUNCTION reject_chat_room_change() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			RAISE EXCEPTION 'forced chat lifecycle failure';
		END $$;
		CREATE TRIGGER reject_chat_room_delete BEFORE DELETE ON chat_room
		FOR EACH ROW EXECUTE FUNCTION reject_chat_room_change();
	`);
	try {
		const source = oracle(roomId);
		await expect(source.call('delete', { roomId }, 'mod')).rejects.toMatchObject({ code: 'P0001' });
		expect(source.moderationLogService.log).not.toHaveBeenCalled();
		expect(await rooms().existsBy({ id: roomId })).toBe(true);
		expect(await memberships().existsBy({ id: 'failuremember' })).toBe(true);
		expect(await resources.redis.get(unread('member', roomId))).toBeNull();
		expect(await resources.redis.sismember(inbox('member'), `room:${roomId}`)).toBe(0);
		await resources.redis.set(unread('member', roomId), '1');
		await resources.redis.sadd(inbox('member'), `room:${roomId}`);

		expect((await call('delete', { roomId }, tokens.mod)).status).toBe(500);
		await drainHttpAppWork(app);
		expect(await audit().countBy({ type: 'deleteChatRoom' })).toBe(before);
		expect(await rooms().existsBy({ id: roomId })).toBe(true);
		expect(await memberships().existsBy({ id: 'failuremember' })).toBe(true);
		expect(await resources.redis.get(unread('member', roomId))).toBeNull();
		expect(await resources.redis.sismember(inbox('member'), `room:${roomId}`)).toBe(0);
	} finally {
		await ds.query('DROP TRIGGER reject_chat_room_delete ON chat_room');
	}
	expect((await call('delete', { roomId }, tokens.mod)).status).toBe(204);
	await drainHttpAppWork(app);
	expect(await audit().countBy({ type: 'deleteChatRoom' })).toBe(before + 1);
	await ds.query(`
		CREATE TRIGGER reject_chat_room_audit BEFORE INSERT ON moderation_log
		FOR EACH ROW EXECUTE FUNCTION reject_chat_room_change();
	`);
	const failureCount = auditFailures.length;
	try {
		expect((await call('delete', { roomId: auditFailureRoom }, tokens.mod)).status).toBe(204);
		await drainHttpAppWork(app);
		expect(await rooms().existsBy({ id: auditFailureRoom })).toBe(false);
		expect(await audit().countBy({ type: 'deleteChatRoom' })).toBe(before + 1);
		expect(auditFailures.slice(failureCount)).toMatchObject([{
			event: 'chat.room-delete-audit-failed', level: 'error', error: { code: 'P0001' },
		}]);
	} finally {
		await ds.query('DROP TRIGGER reject_chat_room_audit ON moderation_log');
		await ds.query('DROP FUNCTION reject_chat_room_change()');
	}
});

test('production create charges the guest quota by default and skips it when explicitly disabled', async () => {
	function guestCreate(base: string) {
		return fetch(`${base}/api/chat/rooms/create`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '2001:db8:429::1' },
			body: '{}',
		});
	}

	for (let i = 0; i < 10; i++) {
		expect((await guestCreate(url)).status).toBe(401);
	}
	const denied = await guestCreate(url);
	expect(denied.status).toBe(429);
	expect(Number(denied.headers.get('retry-after'))).toBeGreaterThan(0);
	expect(await denied.json()).toHaveProperty('error.code', 'RATE_LIMIT_EXCEEDED');

	const disabledApp = createProductionApp({ ...database.config, enableIpRateLimit: false });
	const disabled = await listenHttp(disabledApp, { port: 0 });
	try {
		for (let i = 0; i < 11; i++) {
			expect((await guestCreate(serverUrl(disabled))).status).toBe(401);
		}
	} finally {
		await closeHttp(disabled);
		await drainHttpAppWork(disabledApp);
	}
});

test('a Redis command error leaves the room available to retry deletion after the key is repaired', async () => {
	const roomId = ids.newId(time);
	const userId = 'stranger';
	const flag = unread(userId, roomId);
	const unreadRooms = inbox(userId);
	const wrongType = 'string instead of a set';

	async function seed() {
		await rooms().insert({ id: roomId, ownerId: userId, name: 'Invalid unread state' });
		await resources.redis.set(flag, '1');
		await resources.redis.set(unreadRooms, wrongType);
	}

	try {
		await seed();
		await expect(oracle(roomId).call('delete', { roomId }, userId)).resolves.toBeUndefined();
		expect(await rooms().existsBy({ id: roomId })).toBe(false);
		expect(await resources.redis.get(flag)).toBeNull();
		expect(await resources.redis.get(unreadRooms)).toBe(wrongType);

		await seed();
		const failure = await call('delete', { roomId }, tokens.stranger);
		expect(failure.status).toBe(500);
		expect(await failure.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR', info: { e: { message: expect.stringContaining('WRONGTYPE') } } } });
		expect(await rooms().existsBy({ id: roomId })).toBe(true);
		expect(await resources.redis.get(flag)).toBeNull();
		expect(await resources.redis.get(unreadRooms)).toBe(wrongType);

		await resources.redis.del(unreadRooms);
		await resources.redis.sadd(unreadRooms, `room:${roomId}`, 'room:other');
		expect((await call('delete', { roomId }, tokens.stranger)).status).toBe(204);
		expect(await rooms().existsBy({ id: roomId })).toBe(false);
		expect(await resources.redis.smembers(unreadRooms)).toEqual(['room:other']);
	} finally {
		await resources.redis.del(flag, unreadRooms);
	}
});

test('delete preserves upstream success and moderation audit when an authorized DELETE affects zero rows', async () => {
	const roomId = ids.newId(time);
	const ds = resources.dataSource;
	await rooms().insert({ id: roomId, ownerId: 'owner', name: 'Room retained by trigger' });
	await ds.query(`
		CREATE FUNCTION skip_chat_room_delete() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			RETURN NULL;
		END $$;
		CREATE TRIGGER skip_chat_room_delete BEFORE DELETE ON chat_room
		FOR EACH ROW EXECUTE FUNCTION skip_chat_room_delete();
	`);
	try {
		const source = oracle(roomId);
		await expect(source.call('delete', { roomId }, 'mod')).resolves.toBeUndefined();
		expect(await rooms().existsBy({ id: roomId })).toBe(true);
		expect(source.moderationLogService.log.mock.calls).toEqual([
			[{ id: 'mod' }, 'deleteChatRoom', expect.objectContaining({ roomId })],
		]);

		const existing = await audit().countBy({ userId: 'mod', type: 'deleteChatRoom' });
		expect((await call('delete', { roomId }, tokens.mod)).status).toBe(204);
		await drainHttpAppWork(app);
		expect(await rooms().existsBy({ id: roomId })).toBe(true);
		expect(await audit().countBy({ userId: 'mod', type: 'deleteChatRoom' })).toBe(existing + 1);
	} finally {
		await ds.query('DROP TRIGGER skip_chat_room_delete ON chat_room');
		await ds.query('DROP FUNCTION skip_chat_room_delete()');
	}
});
