/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { MiAccessToken, MiAnnouncement, MiAnnouncementRead, MiModerationLog, MiUser } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { createLogger } from '../../src/platform/logger.js';
import { listenHttp, closeHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import { createAnnouncementAdminUpdateSource } from '../helpers/announcement-admin-update-source.js';
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let seed: Awaited<ReturnType<typeof seedRoleHttp>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let queue: Queue;
let queueUser: string;
let aclAdmin: Redis;
let source: ReturnType<typeof createAnnouncementAdminUpdateSource>;
let url: string;
const deadline = new Date('2099-01-01T00:00:00Z');
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
const jobId = (id: string, date = deadline) => `archiveAnnouncement-${id}-${date.getTime()}`;
const logError = vi.fn();
const logger = { ...createLogger('announcement-update-test', () => {}), error: logError };
const snapshots = async () => ({
	announcements: json(await resources.dataSource.getRepository(MiAnnouncement).find({ order: { id: 'ASC' } })),
	reads: json(await resources.dataSource.getRepository(MiAnnouncementRead).find({ order: { id: 'ASC' } })),
	logs: json((await resources.dataSource.getRepository(MiModerationLog).find()).map(row => ({ userId: row.userId, type: row.type, info: row.info }))),
	newReservation: await (async () => {
		const job = await queue.getJob(jobId('announcement', new Date(changedDeadline)));
		return job ? { data: job.data, opts: job.opts, state: await job.getState() } : null;
	})(),
	jobs: (await queue.getJobs(['delayed', 'waiting', 'active'])).map(job => ({ id: job.id, name: job.name, data: job.data, opts: job.opts })).sort((a, b) => a.id!.localeCompare(b.id!)),
});
const request = (input: object = {}, token: string | null = seed.actors.moderator.token) => fetch(url, {
	method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, i: token }),
});

async function insert(personal = false, dated = true, active = true, remote = false) {
	const recipient = seed.actors.ordinary.id;
	await resources.dataSource.getRepository(MiUser).update(recipient, { host: remote ? 'remote.example' : null });
	await resources.dataSource.getRepository(MiAnnouncement).insert({
		id: 'announcement', title: 'Full snapshot', text: 'Body', imageUrl: 'https://example.test/image',
		icon: 'warning', display: 'dialog', updatedAt: new Date('2025-01-01T00:00:00Z'),
		forExistingUsers: true, silence: true, needConfirmationToRead: true,
		userId: personal ? recipient : null, autoArchiveAt: dated ? deadline : null, isActive: active,
	});
	await resources.dataSource.getRepository(MiAnnouncementRead).insert({ id: 'read', announcementId: 'announcement', userId: recipient });
	if (dated) {
		await queue.add('archiveAnnouncement', { announcementId: 'announcement', autoArchiveAt: deadline.getTime() }, { jobId: jobId('announcement'), delay: 60000 });
		await queue.add('archiveAnnouncement', { announcementId: 'announcement', autoArchiveAt: deadline.getTime() + 1 }, { jobId: jobId('announcement', new Date(deadline.getTime() + 1)), delay: 60000 });
	}
}

async function reset() {
	await drainHttpAppWork(app);
	await queue.obliterate({ force: true });
	// Redis scripts can leave an unindexed job hash after a denied inner ZADD.
	await (await queue.getBackend().client).del(queue.toKey(jobId('announcement', new Date(changedDeadline))));
	await resources.dataSource.getRepository(MiModerationLog).deleteAll();
	await resources.dataSource.getRepository(MiAnnouncement).deleteAll();
	logError.mockClear();
}

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	queueUser = `announcement-update-${randomUUID()}`;
	// Only queue connections authenticate as this short-lived, initially unrestricted user.
	aclAdmin = new Redis({ host: database.config.redis.host, port: database.config.redis.port });
	await aclAdmin.acl('SETUSER', queueUser, 'on', '>test-only', '~*', '&*', '+@all');
	database.config.redisForJobQueue = { ...database.config.redis, username: queueUser, password: 'test-only' };
	resources = await connectResources(database.config, logger);
	seed = await seedRoleHttp(resources.dataSource);
	for (const scope of ['read', 'write']) {
		await resources.dataSource.getRepository(MiAccessToken).insert({ id: seed.codec.newId(), userId: seed.actors.moderator.id, token: `announcement-update-${scope}`, hash: `announcement-update-${scope}`, permission: [`${scope}:admin:announcements`] });
	}
	queue = new Queue('system', baseQueueOptions(database.config.redisForJobQueue, 'system', 5000));
	source = createAnnouncementAdminUpdateSource(resources.dataSource.manager, queue, seed.codec.newId);
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/admin/announcements/update`;
});
beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
	await reset();
});
afterAll(async () => {
	vi.useRealTimers();
	if (server) {
		await closeHttp(server);
	}
	await queue?.obliterate({ force: true });
	await queue?.close();
	await resources?.close();
	if (queueUser && aclAdmin) {
		await aclAdmin.acl('DELUSER', queueUser); 
	}
	await aclAdmin?.quit();
	await database?.close();
});

const changedDeadline = deadline.getTime() + 100000;
const edits = [
	{ title: 'Changed', text: 'Changed body', imageUrl: '', icon: 'error', display: 'banner', silence: false, forExistingUsers: false, needConfirmationToRead: false, autoArchiveAt: changedDeadline },
	{ isActive: false }, { autoArchiveAt: null }, { id: 'announcement' }, { autoArchiveAt: 0 },
	{ isActive: true, autoArchiveAt: changedDeadline },
];

test.each(edits.flatMap((edit, index) => [false, true].map(personal => ({ edit, index, personal }))))('normal HTTP update equals literal PG/Redis source: edit=$index personal=$personal', async ({ edit, index, personal }) => {
	const active = index !== 5;
	const dated = index !== 5;
	await insert(personal, dated, active, personal);
	const input = { id: 'announcement', ...edit };
	await source.call(input, seed.actors.moderator.id);
	await source.idle();
	const expected = await snapshots();
	await reset();
	await insert(personal, dated, active, personal);
	const response = await request(input);
	expect(response.status).toBe(204);
	expect(response.headers.get('Cache-Control')).toBe('private, max-age=0, must-revalidate');
	await drainHttpAppWork(app);
	expect(await snapshots()).toEqual(expected);
	expect(expected.reads).toHaveLength(1);
	expect(expected.logs).toHaveLength(1);
	expect(expected.logs[0].type).toBe(personal ? 'updateUserAnnouncement' : 'updateGlobalAnnouncement');
	expect(expected.announcements[0].imageUrl).toBeNull();
	expect(expected.announcements[0].updatedAt).toBe(new Date().toISOString());
	if (dated) {
		expect(expected.jobs.map(job => job.id)).toContain(jobId('announcement', new Date(deadline.getTime() + 1)));
	}
});

test.each(['root', 'administrator', 'moderator'] as const)('%s may update and keep a nonempty image URL', async actor => {
	await insert(false, false);
	expect((await request({ id: 'announcement', imageUrl: 'image' }, seed.actors[actor].token)).status).toBe(204);
	await drainHttpAppWork(app);
	expect((await snapshots()).announcements[0].imageUrl).toBe('image');
});

test.each(['ordinary', 'expired', 'suspended'] as const)('%s rejects invalid input before state changes', async actor => {
	await insert(); const before = await snapshots();
	expect((await request({ autoArchiveAt: -1 }, seed.actors[actor].token)).status).toBe(403);
	expect(await snapshots()).toEqual(before);
});

test('credential, scope, schema, invalid date and missing target match fixed endpoint errors', async () => {
	expect(source.meta).toMatchObject({ requireCredential: true, requireModerator: true, kind: 'write:admin:announcements' });
	for (const [token, code] of [[null, 'CREDENTIAL_REQUIRED'], ['invalid', 'AUTHENTICATION_FAILED'], ['announcement-update-read', 'PERMISSION_DENIED']] as const) {
		expect((await (await request({}, token)).json()).error.code).toBe(code);
	}
	for (const input of [{}, { id: 123 }, { id: '' }, { id: 'a', title: '' }, { id: 'a', text: '' }, { id: 'a', icon: 'bad' }, { id: 'a', display: 'bad' }, { id: 'a', isActive: null }, { id: 'a', autoArchiveAt: 1.5 }]) {
		expect((await request(input)).status).toBe(400);
		await expect(source.call(input, seed.actors.moderator.id)).rejects.toThrow();
	}
	for (const autoArchiveAt of [-1, 8640000000000001]) {
		const input = { id: 'missing', autoArchiveAt };
		expect((await (await request(input)).json()).error).toMatchObject(source.meta.errors.invalidAutoArchiveAt);
		await expect(source.call(input, seed.actors.moderator.id)).rejects.toMatchObject(source.meta.errors.invalidAutoArchiveAt);
	}
	expect((await (await request({ id: 'missing' })).json()).error).toMatchObject(source.meta.errors.noSuchAnnouncement);
	expect((await fetch(url)).status).toBe(405);
	await insert(false, false);
	expect((await request({ id: 'announcement' }, 'announcement-update-write')).status).toBe(204);
});

test('storage rejection preserves old row, reads, jobs and audit, matching source', async () => {
	await insert(); const before = await snapshots();
	await resources.dataSource.query('CREATE FUNCTION reject_announcement_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION \'storage failure\'; END $$');
	await resources.dataSource.query('CREATE TRIGGER reject_update BEFORE UPDATE ON announcement FOR EACH ROW EXECUTE FUNCTION reject_announcement_update()');
	try {
		await expect(source.call({ id: 'announcement', title: 'changed' }, seed.actors.moderator.id)).rejects.toThrow('storage failure');
		expect((await request({ id: 'announcement', title: 'changed' })).status).toBe(500);
		expect(await snapshots()).toEqual(before);
	} finally {
		await resources.dataSource.query('DROP TRIGGER reject_update ON announcement'); 
	}
});

test.each(['cancel', 'schedule-after-cancel', 'schedule-without-old'] as const)('Redis %s failure keeps saved update and prior effects, matching source', async stage => {
	const dated = stage !== 'schedule-without-old';
	const command = stage === 'cancel' ? 'eval' : 'zadd';
	const deny = command === 'eval' ? ['-eval', '-evalsha'] : ['-zadd'];
	const allow = command === 'eval' ? ['+eval', '+evalsha'] : ['+zadd'];
	const input = { id: 'announcement', title: 'Saved before queue failure', autoArchiveAt: changedDeadline };

	async function run(reference: boolean) {
		await insert(false, dated);
		await resources.redis.acl('SETUSER', queueUser, ...deny);
		try {
			if (reference) {
				await expect(source.call(input, seed.actors.moderator.id)).rejects.toThrow(); 
			} else {
				expect((await request(input)).status).toBe(500); 
			}
		} finally {
			await resources.redis.acl('SETUSER', queueUser, ...allow); 
		}
		return snapshots();
	}

	const expected = await run(true); await reset();
	expect(await run(false)).toEqual(expected);
	expect(expected.announcements[0].title).toBe(input.title);
	expect(expected.logs).toEqual([]);
	expect(expected.jobs.map(job => job.id).includes(jobId('announcement'))).toBe(stage === 'cancel');
});

test('audit write rejection preserves HTTP success, saved row and rescheduled job', async () => {
	await insert();
	await resources.dataSource.query('ALTER TABLE moderation_log ADD CONSTRAINT announcement_update_audit_failure CHECK (type NOT IN (\'updateGlobalAnnouncement\', \'updateUserAnnouncement\'))');
	try {
		expect((await request({ id: 'announcement', autoArchiveAt: changedDeadline })).status).toBe(204);
		await drainHttpAppWork(app);
		const saved = await snapshots();
		expect(saved.logs).toEqual([]);
		expect(saved.announcements[0].autoArchiveAt).toBe(new Date(changedDeadline).toISOString());
		expect(saved.jobs.map(job => job.id)).toContain(jobId('announcement', new Date(changedDeadline)));
		expect(logError).toHaveBeenCalledWith('announcement.audit-failed', expect.objectContaining({ error: expect.any(Error) }));
	} finally {
		await resources.dataSource.query('ALTER TABLE moderation_log DROP CONSTRAINT announcement_update_audit_failure'); 
	}
});
test('HTTP completes while only audit writes are blocked, and application drain waits for it', async () => {
	await insert(false, false);
	const lock = resources.dataSource.createQueryRunner();
	await lock.connect();
	await lock.startTransaction();
	await lock.query('LOCK TABLE moderation_log IN SHARE MODE');
	let response: Response | undefined;
	const operation = request({ id: 'announcement', title: 'changed' }).then(value => {
		response = value; return value; 
	});
	let drained = false;
	let draining: Promise<void> | undefined;
	try {
		await vi.waitFor(() => expect(response?.status).toBe(204));
		await vi.waitFor(async () => {
			const waiting = await resources.dataSource.query('SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = \'Lock\' AND query LIKE \'%INSERT INTO%moderation_log%\'');
			expect(waiting.length).toBeGreaterThan(0);
		});
		draining = drainHttpAppWork(app).then(() => {
			drained = true; 
		});
		const outcome = await Promise.race([
			draining.then(() => 'completed'),
			new Promise<string>(resolve => setTimeout(() => resolve('still-pending'), 100)),
		]);
		expect(outcome).toBe('still-pending');
		expect(drained).toBe(false);
		expect(await resources.dataSource.getRepository(MiModerationLog).count()).toBe(0);
	} finally {
		await lock.rollbackTransaction();
		await lock.release();
		await operation;
		await draining;
	}
	expect(drained).toBe(true);
	expect(await resources.dataSource.getRepository(MiModerationLog).count()).toBe(1);
});

