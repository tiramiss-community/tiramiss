/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { Queue, Worker } from 'bullmq';
import { MiAccessToken, MiAnnouncement, MiAnnouncementRead, MiModerationLog, MiUser } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { baseQueueOptions, baseWorkerOptions } from '../../src/platform/job-queue/connection.js';
import { createLogger } from '../../src/platform/logger.js';
import { listenHttp, closeHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import { createAnnouncementAdminDeleteSource } from '../helpers/announcement-admin-delete-source.js';
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let seed: Awaited<ReturnType<typeof seedRoleHttp>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let queue: Queue;
let source: ReturnType<typeof createAnnouncementAdminDeleteSource>;
let url: string;
const deadline = new Date('2099-01-01T00:00:00Z');
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
const jobId = (id: string, date = deadline) => `archiveAnnouncement-${id}-${date.getTime()}`;
const logError = vi.fn();
const logger = { ...createLogger('announcement-delete-test', () => {}), error: logError };
const snapshots = async () => ({
	announcements: json(await resources.dataSource.getRepository(MiAnnouncement).find({ order: { id: 'ASC' } })),
	reads: json(await resources.dataSource.getRepository(MiAnnouncementRead).find({ order: { id: 'ASC' } })),
	logs: json((await resources.dataSource.getRepository(MiModerationLog).find()).map(row => ({ userId: row.userId, type: row.type, info: row.info }))),
	jobs: (await queue.getJobs(['delayed', 'waiting', 'active'])).map(job => job.id).sort(),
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
	await resources.dataSource.getRepository(MiModerationLog).deleteAll();
	await resources.dataSource.getRepository(MiAnnouncement).deleteAll();
	logError.mockClear();
}

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, logger);
	seed = await seedRoleHttp(resources.dataSource);
	for (const scope of ['read', 'write']) {
		await resources.dataSource.getRepository(MiAccessToken).insert({ id: seed.codec.newId(), userId: seed.actors.moderator.id, token: `announcement-delete-${scope}`, hash: `announcement-delete-${scope}`, permission: [`${scope}:admin:announcements`] });
	}
	queue = new Queue('system', baseQueueOptions(database.config.redisForJobQueue, 'system', 5000));
	source = createAnnouncementAdminDeleteSource(resources.dataSource.manager, queue, seed.codec.newId);
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/admin/announcements/delete`;
});
beforeEach(reset);
afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	await queue?.obliterate({ force: true });
	await queue?.close();
	await resources?.close();
	await database?.close();
});

test.each([[false, true, true, false], [true, true, true, false], [true, true, false, true], [false, false, false, false]])('normal HTTP deletion equals fixed PG/Redis service: personal=%s dated=%s active=%s remote=%s', async (personal, dated, active, remote) => {
	await insert(personal, dated, active, remote);
	await source.call({ id: 'announcement' }, seed.actors.moderator.id);
	await source.idle();
	const expected = await snapshots();
	await reset();
	await insert(personal, dated, active, remote);
	const response = await request({ id: 'announcement' });
	expect(response.status).toBe(204);
	expect(response.headers.get('Cache-Control')).toBe('private, max-age=0, must-revalidate');
	await drainHttpAppWork(app);
	expect(await snapshots()).toEqual(expected);
	expect(expected.announcements).toEqual([]);
	expect(expected.reads).toEqual([]);
	expect(expected.logs).toHaveLength(1);
	if (dated) {
		expect(expected.jobs).toEqual([jobId('announcement', new Date(deadline.getTime() + 1))]);
	}
});

test.each(['root', 'administrator', 'moderator'] as const)('%s can delete an undated announcement', async actor => {
	await insert(false, false);
	expect((await request({ id: 'announcement' }, seed.actors[actor].token)).status).toBe(204);
	await drainHttpAppWork(app);
	expect((await snapshots()).logs).toMatchObject([{ userId: seed.actors[actor].id }]);
});

test.each(['ordinary', 'expired', 'suspended'] as const)('%s is rejected before malformed input and leaves state unchanged', async actor => {
	await insert();
	const before = await snapshots();
	expect((await request({}, seed.actors[actor].token)).status).toBe(403);
	expect(await snapshots()).toEqual(before);
});

test('credential, scope, schema, nonexistent target, GET and repeated delete use fixed error boundaries', async () => {
	expect(source.meta).toMatchObject({ requireCredential: true, requireModerator: true, kind: 'write:admin:announcements' });
	for (const [token, code] of [[null, 'CREDENTIAL_REQUIRED'], ['invalid', 'AUTHENTICATION_FAILED'], ['announcement-delete-read', 'PERMISSION_DENIED']] as const) {
		expect((await (await request({}, token)).json()).error.code).toBe(code);
	}
	for (const input of [{}, { id: 123 }, { id: '' }]) {
		expect((await request(input)).status).toBe(400);
		await expect(source.call(input, seed.actors.moderator.id)).rejects.toThrow();
	}
	const missing = async () => {
		const response = await request({ id: 'announcement' });
		expect(response.status).toBe(400);
		expect((await response.json()).error).toMatchObject(source.meta.errors.noSuchAnnouncement);
	};
	await missing();
	await expect(source.call({ id: 'announcement' }, seed.actors.moderator.id)).rejects.toMatchObject(source.meta.errors.noSuchAnnouncement);
	expect((await fetch(url)).status).toBe(405);
	await insert(false, false);
	expect((await request({ id: 'announcement' }, 'announcement-delete-write')).status).toBe(204);
	await drainHttpAppWork(app);
	await missing();
	expect((await snapshots()).logs).toHaveLength(1);
});

test('actual delete storage failure leaves announcement, cascade reads, reservation and audit unchanged', async () => {
	await insert();
	const before = await snapshots();
	await resources.dataSource.query('CREATE FUNCTION reject_announcement_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION \'storage failure\'; END $$');
	await resources.dataSource.query('CREATE TRIGGER reject_delete BEFORE DELETE ON announcement FOR EACH ROW EXECUTE FUNCTION reject_announcement_delete()');
	try {
		await expect(source.call({ id: 'announcement' }, seed.actors.moderator.id)).rejects.toThrow('storage failure');
		expect((await request({ id: 'announcement' })).status).toBe(500);
		expect(await snapshots()).toEqual(before);
	} finally {
		await resources.dataSource.query('DROP TRIGGER reject_delete ON announcement');
	}
});

test('actual Redis cancellation failure returns 500 after deletion, leaves the reservation and emits no audit', async () => {
	await insert();
	await resources.redis.acl('SETUSER', 'default', '-eval', '-evalsha');
	try {
		await expect(source.call({ id: 'announcement' }, seed.actors.moderator.id)).rejects.toThrow();
		await resources.redis.acl('SETUSER', 'default', '+eval', '+evalsha');
		const expected = await snapshots();
		await resources.dataSource.getRepository(MiAnnouncement).insert({ id: 'announcement', title: 'retry', text: 'Body', autoArchiveAt: deadline });
		await resources.redis.acl('SETUSER', 'default', '-eval', '-evalsha');
		expect((await request({ id: 'announcement' })).status).toBe(500);
		await resources.redis.acl('SETUSER', 'default', '+eval', '+evalsha');
		expect(await snapshots()).toEqual(expected);
		expect(expected.logs).toEqual([]);
		expect(expected.jobs).toContain(jobId('announcement'));
	} finally {
		await resources.redis.acl('SETUSER', 'default', '+eval', '+evalsha');
	}
});

test('actual audit failure preserves HTTP success, deletion and cancellation and is diagnosed during drain', async () => {
	await insert();
	await resources.dataSource.query('ALTER TABLE moderation_log ADD CONSTRAINT announcement_audit_failure CHECK (type NOT IN (\'deleteGlobalAnnouncement\', \'deleteUserAnnouncement\'))');
	try {
		expect((await request({ id: 'announcement' })).status).toBe(204);
		await drainHttpAppWork(app);
		const saved = await snapshots();
		expect(saved.announcements).toEqual([]);
		expect(saved.reads).toEqual([]);
		expect(saved.logs).toEqual([]);
		expect(saved.jobs).not.toContain(jobId('announcement'));
		expect(logError).toHaveBeenCalledWith('announcement.audit-failed', expect.objectContaining({ error: expect.any(Error) }));
	} finally {
		await resources.dataSource.query('ALTER TABLE moderation_log DROP CONSTRAINT announcement_audit_failure');
	}
});

test('HTTP completes while only audit writes are blocked, and application drain waits for it', async () => {
	await insert(false, false);
	const lock = resources.dataSource.createQueryRunner();
	await lock.connect();
	await lock.startTransaction();
	await lock.query('LOCK TABLE moderation_log IN SHARE MODE');
	let response: Response | undefined;
	const operation = request({ id: 'announcement' }).then(value => {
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

test('a locked archive job is retained while deletion and audit succeed, matching native source remove semantics', async () => {
	async function run(reference: boolean) {
		await insert();
		await (await queue.getJob(jobId('announcement')))!.promote();
		const worker = new Worker('system', async () => {}, { ...baseWorkerOptions(database.config.redisForJobQueue, 'system', 5000), autorun: false });
		try {
			const job = await worker.getNextJob('delete-test-lock', { block: false });
			expect(job?.id).toBe(jobId('announcement'));
			if (reference) {
				await source.call({ id: 'announcement' }, seed.actors.moderator.id);
				await source.idle();
			} else {
				expect((await request({ id: 'announcement' })).status).toBe(204);
				await drainHttpAppWork(app);
			}
			expect(await job!.getState()).toBe('active');
			return snapshots();
		} finally {
			await worker.close(true);
		}
	}

	const expected = await run(true);
	await reset();
	expect(await run(false)).toEqual(expected);
	expect(expected.announcements).toEqual([]);
	expect(expected.logs).toHaveLength(1);
	expect(expected.jobs).toContain(jobId('announcement'));
});
