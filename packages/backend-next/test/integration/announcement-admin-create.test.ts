/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { Queue } from 'bullmq';
import { WebSocket } from 'ws';
import { openPostingWebSocket } from '../../src/composition/posting-websocket.js';
import { Redis } from 'ioredis';
import { MiAccessToken, MiAnnouncement, MiModerationLog, MiUser, MiUserProfile } from 'backend-upstream/entities';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { createAnnouncementAdminCreateSource } from '../helpers/announcement-admin-create-source.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { listenHttp, closeHttp, registerHttpDrain } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let seed: Awaited<ReturnType<typeof seedRoleHttp>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let url: string;
let queue: Queue;
let queueUser: string;
let pubUser: string;
let subscriber: Redis;
let aclAdmin: Redis;
let source: ReturnType<typeof createAnnouncementAdminCreateSource>;
const events: unknown[] = [];
const now = new Date('2027-01-01T00:00:00Z');
const deadline = new Date('2099-01-01T00:00:00Z').getTime();
const logError = vi.fn();
const input = { title: 'Title', text: 'Body', imageUrl: '' };
const json = (value: unknown) => JSON.parse(JSON.stringify(value));

async function snapshot() {
	await subscriber.ping();
	const rows = await resources.dataSource.getRepository(MiAnnouncement).find();
	const value = {
		rows,
		logs: (await resources.dataSource.getRepository(MiModerationLog).find()).map(row => ({ userId: row.userId, type: row.type, info: row.info })),
		jobs: (await queue.getJobs(['delayed', 'waiting', 'active'])).map(job => ({ id: job.id, name: job.name, data: job.data, opts: job.opts })),
		events: [...events],
	};
	return JSON.parse(JSON.stringify(value).replaceAll(rows[0]?.id ?? 'unused-id', 'created-announcement'));
}

async function reset() {
	await drainHttpAppWork(app);
	await queue.obliterate({ force: true });
	for (const key of await aclAdmin.keys(`${database.config.redis.prefix}:queue:system:*`)) {
		await aclAdmin.del(key);
	}
	await resources.dataSource.getRepository(MiModerationLog).deleteAll();
	await resources.dataSource.getRepository(MiAnnouncement).deleteAll();
	await subscriber.ping();
	events.length = 0;
	logError.mockClear();
}

const request = (input: object = {}, token: string | null = seed.actors.moderator.token) => fetch(url, {
	method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, i: token }),
});

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	queueUser = `create-queue-${randomUUID()}`;
	pubUser = `create-pub-${randomUUID()}`;
	aclAdmin = new Redis({ host: database.config.redis.host, port: database.config.redis.port });
	for (const user of [queueUser, pubUser]) {
		await aclAdmin.acl('SETUSER', user, 'on', '>test-only', '~*', '&*', '+@all');
	}
	database.config.redisForJobQueue = { ...database.config.redis, username: queueUser, password: 'test-only' };
	database.config.redisForPubsub = { ...database.config.redis, username: pubUser, password: 'test-only' };
	resources = await connectResources(database.config, { ...createLogger('announcement-create-test', () => {}), error: logError });
	seed = await seedRoleHttp(resources.dataSource);
	for (const name of ['ordinary', 'moderator']) {
		await resources.dataSource.getRepository(MiUserProfile).insert({ userId: seed.actors[name].id });
	}
	for (const scope of ['read', 'write']) {
		await resources.dataSource.getRepository(MiAccessToken).insert({ id: seed.codec.newId(), userId: seed.actors.moderator.id, token: `create-${scope}`, hash: `create-${scope}`, permission: [`${scope}:admin:announcements`] });
	}
	queue = new Queue('system', baseQueueOptions(database.config.redisForJobQueue, 'system', 5000));
	subscriber = new Redis({ host: database.config.redis.host, port: database.config.redis.port });
	subscriber.on('message', (topic, value) => events.push({ topic, ...JSON.parse(value) }));
	await subscriber.subscribe('example.test');
	source = createAnnouncementAdminCreateSource(resources.dataSource.manager, queue, aclAdmin, seed.codec.newId, seed.codec.createdAtFromId);
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/admin/announcements/create`;
	const streaming = await openPostingWebSocket(server, resources, database.config, () => {});
	registerHttpDrain(server, streaming.close);
});
beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(now);
	await reset();
});
afterAll(async () => {
	vi.useRealTimers();
	if (server) {
		await closeHttp(server);
	}
	if (app) {
		await drainHttpAppWork(app);
	}
	subscriber?.disconnect();
	await queue?.obliterate({ force: true });
	await queue?.close();
	await resources?.close();
	if (aclAdmin) {
		await aclAdmin.acl('DELUSER', queueUser, pubUser);
		await aclAdmin.quit();
	}
	await database?.close();
});

test('moderator creates an announcement through canonical HTTP', async () => {
	const response = await request({ title: 'Title', text: 'Body', imageUrl: '' });
	expect(response.status).toBe(200);
	expect(await response.json()).toMatchObject({ title: 'Title', text: 'Body', imageUrl: null, icon: 'info', display: 'normal', forYou: false });
});

const cases = [
	{}, { silence: true, forExistingUsers: true, needConfirmationToRead: true, icon: 'warning', display: 'dialog', imageUrl: 'https://example.test/image' },
	{ autoArchiveAt: deadline }, { autoArchiveAt: deadline, silence: true, icon: 'success', display: 'banner' },
];
test.each(cases.flatMap((edit, index) => ['global', 'local', 'remote'].map(target => ({ edit, index, target }))))('HTTP, PG, reservation, Redis publication and audit match source: $index target=$target', async ({ edit, target }) => {
	const personal = target !== 'global';
	await resources.dataSource.getRepository(MiUser).update(seed.actors.ordinary.id, { host: target === 'remote' ? 'remote.example' : null });
	const value = { ...input, ...edit, ...(personal ? { userId: seed.actors.ordinary.id } : {}) };
	const packed = await source.call(value, seed.actors.moderator.id);
	await source.idle();
	const expected = await snapshot();
	await reset();
	const response = await request(value);
	expect(response.status).toBe(200);
	const actual = await response.json();
	expect({ ...actual, id: 'created' }).toEqual({ ...json(packed), id: 'created' });
	await drainHttpAppWork(app);
	expect(await snapshot()).toEqual(expected);
	expect(expected.rows).toHaveLength(1);
	expect(expected.rows[0]).toMatchObject({ updatedAt: null, isActive: true, imageUrl: edit.imageUrl ?? null });
	expect(expected.logs[0].type).toBe(personal ? 'createUserAnnouncement' : 'createGlobalAnnouncement');
	expect(expected.events).toEqual([{ topic: 'example.test', channel: personal ? `mainStream:${seed.actors.ordinary.id}` : 'broadcast', message: { type: 'announcementCreated', body: { announcement: { ...actual, id: 'created-announcement' } } } }]);
	expect(expected.jobs).toHaveLength('autoArchiveAt' in edit ? 1 : 0);
	expect(actual.forYou).toBe(false);
	expect(actual).not.toHaveProperty('isRead');
});

test.each(['root', 'administrator', 'moderator'])('%s and write-scoped moderator may create', async actor => {
	expect((await request(input, seed.actors[actor].token)).status).toBe(200);
	expect((await request(input, 'create-write')).status).toBe(200);
});
test.each(['ordinary', 'expired', 'suspended'])('%s rejects before schema and writing', async actor => {
	expect((await request({}, seed.actors[actor].token)).status).toBe(403);
	expect((await snapshot()).rows).toEqual([]);
});
test('credential and scope reject before writes; endpoint rejects GET', async () => {
	expect(source.meta).toMatchObject({ requireCredential: true, requireModerator: true, kind: 'write:admin:announcements' });
	for (const [token, code] of [[null, 'CREDENTIAL_REQUIRED'], ['invalid', 'AUTHENTICATION_FAILED'], ['create-read', 'PERMISSION_DENIED']] as const) {
		expect((await (await request({}, token)).json()).error.code).toBe(code);
	}
	expect((await fetch(url)).status).toBe(405);
	expect((await snapshot()).rows).toEqual([]);
});
test.each([{}, { title: '' }, { text: '' }, { icon: 'bad' }, { display: 'bad' }, { imageUrl: 1 }, { userId: '' }, { silence: null }, { autoArchiveAt: 1.5 }])('schema matches fixed endpoint: %j', async edit => {
	const value = Object.keys(edit).length ? { ...input, ...edit } : {};
	await expect(source.call(value, seed.actors.moderator.id)).rejects.toThrow();
	expect((await request(value)).status).toBe(400);
	expect((await snapshot()).rows).toEqual([]);
});
test.each([-1, 0, now.getTime(), 8640000000000001])('invalid archive timestamp %s rejects before storage', async autoArchiveAt => {
	const value = { ...input, autoArchiveAt };
	await expect(source.call(value, seed.actors.moderator.id)).rejects.toMatchObject(source.meta.errors.invalidAutoArchiveAt);
	expect((await (await request(value)).json()).error).toMatchObject(source.meta.errors.invalidAutoArchiveAt);
	expect((await snapshot()).rows).toEqual([]);
});
test.each([{ userId: 'missing' }, { title: 'x'.repeat(257) }])('PG insert rejection has no reservation, publication or audit: %j', async edit => {
	const value = { ...input, ...edit, autoArchiveAt: deadline };
	await expect(source.call(value, seed.actors.moderator.id)).rejects.toThrow();
	expect((await request(value)).status).toBe(500);
	expect(await snapshot()).toEqual({ rows: [], logs: [], jobs: [], events: [] });
});
test('Redis scheduling failure leaves row saved and prevents publication/audit, matching source', async () => {
	async function run(reference: boolean) {
		await aclAdmin.acl('SETUSER', queueUser, '-zadd');
		try {
			if (reference) {
				await expect(source.call({ ...input, autoArchiveAt: deadline }, seed.actors.moderator.id)).rejects.toThrow();
			} else {
				expect((await request({ ...input, autoArchiveAt: deadline })).status).toBe(500);
			}
		} finally {
			await aclAdmin.acl('SETUSER', queueUser, '+zadd');
		}
		return snapshot();
	}

	const expected = await run(true);
	await reset();
	expect(await run(false)).toEqual(expected);
	expect(expected.rows).toHaveLength(1);
	expect(expected.events).toEqual([]);
	expect(expected.logs).toEqual([]);
	expect(expected.jobs).toEqual([]);
});
test('Redis publication failure keeps HTTP success, reservation and audit', async () => {
	await aclAdmin.acl('SETUSER', pubUser, '-publish');
	try {
		expect((await request({ ...input, autoArchiveAt: deadline })).status).toBe(200);
		await drainHttpAppWork(app);
		expect(await snapshot()).toMatchObject({ rows: [expect.anything()], jobs: [expect.anything()], logs: [expect.anything()], events: [] });
		expect(logError).toHaveBeenCalledWith('announcement.publish-failed', expect.objectContaining({ error: expect.any(Error) }));
	} finally {
		await aclAdmin.acl('SETUSER', pubUser, '+publish');
	}
});
test('audit write rejection keeps HTTP success, reservation and publication', async () => {
	await resources.dataSource.query("ALTER TABLE moderation_log ADD CONSTRAINT create_audit_failure CHECK (type NOT IN ('createGlobalAnnouncement', 'createUserAnnouncement'))");
	try {
		expect((await request({ ...input, autoArchiveAt: deadline })).status).toBe(200);
		await drainHttpAppWork(app);
		expect(await snapshot()).toMatchObject({ rows: [expect.anything()], jobs: [expect.anything()], logs: [], events: [expect.anything()] });
		expect(logError).toHaveBeenCalledWith('announcement.audit-failed', expect.objectContaining({ error: expect.any(Error) }));
	} finally {
		await resources.dataSource.query('ALTER TABLE moderation_log DROP CONSTRAINT create_audit_failure');
	}
});

test('HTTP completes while audit is blocked and application drain waits for its completion', async () => {
	const lock = resources.dataSource.createQueryRunner();
	await lock.connect();
	await lock.startTransaction();
	await lock.query('LOCK TABLE moderation_log IN SHARE MODE');
	let response: Response | undefined;
	const operation = request(input).then(value => {
		response = value; return value;
	});
	let draining: Promise<void> | undefined;
	try {
		await vi.waitFor(() => expect(response?.status).toBe(200));
		await vi.waitFor(async () => {
			const waiting = await resources.dataSource.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%INSERT INTO%moderation_log%'");
			expect(waiting.length).toBeGreaterThan(0);
		});
		draining = drainHttpAppWork(app);
		expect(await Promise.race([draining.then(() => 'completed'), new Promise<string>(resolve => setTimeout(() => resolve('pending'), 100))])).toBe('pending');
		expect(await resources.dataSource.getRepository(MiModerationLog).count()).toBe(0);
	} finally {
		await lock.rollbackTransaction();
		await lock.release();
		await operation;
		await draining;
	}
	expect(await resources.dataSource.getRepository(MiModerationLog).count()).toBe(1);
});

test('created announcements reach guest/global sockets and only the targeted main channel', async () => {
	async function connect(token?: string) {
		const socket = new WebSocket(`${url.slice(0, url.indexOf('/api/')).replace('http:', 'ws:')}/streaming${token ? `?i=${token}` : ''}`);
		const messages: any[] = [];
		socket.on('message', data => messages.push(JSON.parse(data.toString())));
		await new Promise<void>((resolve, reject) => {
			socket.once('open', resolve); socket.once('error', reject);
		});
		if (token) {
			socket.send(JSON.stringify({ type: 'connect', body: { channel: 'main', id: 'main', pong: true } }));
			await vi.waitFor(() => expect(messages).toContainEqual({ type: 'connected', body: { id: 'main' } }));
		}
		return { socket, messages };
	}

	const recipient = await connect(seed.actors.ordinary.token);
	const other = await connect(seed.actors.moderator.token);
	const guest = await connect();
	try {
		const global = await (await request({ ...input, silence: true })).json();
		const globalEvent = { type: 'announcementCreated', body: { announcement: global } };
		await vi.waitFor(() => {
			expect(recipient.messages).toContainEqual(globalEvent);
			expect(other.messages).toContainEqual(globalEvent);
			expect(guest.messages).toContainEqual(globalEvent);
		});
		const personal = await (await request({ ...input, userId: seed.actors.ordinary.id, silence: true })).json();
		await vi.waitFor(() => expect(recipient.messages).toContainEqual({ type: 'channel', body: { id: 'main', type: 'announcementCreated', body: { announcement: personal } } }));
		// A later broadcast on the same publisher confirms all sockets passed the personal event.
		await resources.postingStream.broadcast('barrier', {});
		await vi.waitFor(() => {
			expect(other.messages).toContainEqual({ type: 'barrier', body: {} });
			expect(guest.messages).toContainEqual({ type: 'barrier', body: {} });
		});
		expect(other.messages.filter(message => message.body?.body?.announcement?.id === personal.id)).toEqual([]);
		expect(guest.messages.filter(message => message.body?.announcement?.id === personal.id)).toEqual([]);
	} finally {
		recipient.socket.terminate(); other.socket.terminate(); guest.socket.terminate();
	}
});
