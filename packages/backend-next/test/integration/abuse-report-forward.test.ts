/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { MiAbuseUserReport, MiAccessToken, MiMeta, MiModerationLog, MiSystemAccount, MiUser, MiUserKeypair } from 'backend-upstream/entities';
import { Queue } from 'bullmq';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { startQueueWorkers } from '../../src/composition/queue-workers.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { DELIVER } from '../../src/platform/job-queue/deliver.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createAbuseForwardSource } from '../helpers/abuse-reports-source.js';
import { createTestDatabase } from '../helpers/database.js';
import { createTestLogger } from '../helpers/logger.js';
import { startInboxRecorder } from '../helpers/outbound-http-fakes.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import type { DeliverJob } from '../../src/modules/federation/public.js';

const permission = 'write:admin:resolve-abuse-user-report';
const comment = '通報 <report>\nhttps://remote.test/notes/one';
const uri = 'https://remote.test/users/target';
const path = '/inbox/target';
const events: Record<string, unknown>[] = [];
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let server: Awaited<ReturnType<typeof listenHttp>>;
let inbox: Awaited<ReturnType<typeof startInboxRecorder>>;
let app: ReturnType<typeof createBackendHttpApp>;
let queue: Queue<DeliverJob>;
let source: ReturnType<typeof createAbuseForwardSource>;
let actors: Awaited<ReturnType<typeof seedRoleHttp>>['actors'];
let makeId: () => string;
let target: string;
let reportId: string;
let before: MiAbuseUserReport;
let endpoint: string;
const reports = () => resources.dataSource.getRepository(MiAbuseUserReport);
const logs = () => resources.dataSource.getRepository(MiModerationLog);
const users = () => resources.dataSource.getRepository(MiUser);

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createTestLogger('forward-abuse-report', value => events.push(JSON.parse(value))));
	const seeded = await seedRoleHttp(resources.dataSource);
	actors = seeded.actors;
	makeId = () => seeded.codec.newId(Date.now());
	await resources.dataSource.getRepository(MiMeta).update('singleton', { federation: 'all' });
	for (const [name, scopes] of [['write', [permission]], ['read', ['read:admin:abuse-user-reports']]] as const) {
		const token = `forward-report-test-${name}`;
		await resources.dataSource.getRepository(MiAccessToken).insert({ id: makeId(), userId: actors.moderator.id, token, hash: token, permission: [...scopes] });
		actors[name] = { id: actors.moderator.id, token };
	}

	inbox = await startInboxRecorder();
	target = makeId();
	await users().insert({
		id: target, host: 'remote.test', username: 'target', usernameLower: 'target', uri,
		inbox: `${inbox.origin}${path}`, sharedInbox: `${inbox.origin}/inbox/shared`,
	});
	queue = new Queue(DELIVER, baseQueueOptions(database.config.redisForJobQueue, DELIVER, 5000));
	await queue.waitUntilReady();
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	const { port } = server.address() as { port: number };
	endpoint = `http://127.0.0.1:${port}/api/admin/forward-abuse-user-report`;
});

beforeEach(async () => {
	await logs().delete({ type: 'forwardAbuseReport' });
	reportId = makeId();
	await reports().insert({
		id: reportId, targetUserId: target, targetUserHost: 'stored-remote.test',
		reporterId: actors.ordinary.id, reporterHost: null, comment, moderationNote: 'private note',
	});
	before = await reports().findOneByOrFail({ id: reportId });
	source = createAbuseForwardSource(resources.dataSource.manager, database.config.url, actors.root.id, queue);
	events.length = 0;
	inbox.deliveries.length = 0;
	inbox.respond(path, 202);
});

afterEach(async () => {
	await drainHttpAppWork(app);
	await queue.obliterate({ force: true });
});

afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	await inbox?.close();
	await queue?.close();
	await resources?.close();
	await database?.close();
});

async function post(input: object, token: string | null) {
	const response = await fetch(endpoint, {
		method: 'POST', headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ ...input, ...(token === null ? {} : { i: token }) }),
	});
	const body = response.status === 204 ? undefined : await response.json();
	return { status: response.status, body };
}

function callSource(fields: object = { reportId }, role = 'moderator') {
	const actor = actors[role];
	return source.call(fields, actor ? {
		id: actor.id,
		isModerator: ['moderator', 'read', 'write'].includes(role),
		isAdministrator: role === 'administrator',
		isSuspended: role === 'suspended',
		permissions: role === 'read' ? ['read:admin:abuse-user-reports'] : role === 'write' ? [permission] : undefined,
	} : null);
}

async function resetForward() {
	await reports().update(reportId, { forwarded: false });
	await logs().delete({ type: 'forwardAbuseReport' });
}

async function snapshot() {
	const saved = await reports().findOneByOrFail({ id: reportId });
	const audit = (await logs().findBy({ type: 'forwardAbuseReport' }))
		.map(({ userId, type, info }) => ({ userId, type, info }));
	return { saved, audit };
}

async function pendingJob(state: 'waiting' | 'delayed' | 'completed') {
	await vi.waitFor(async () => expect(await queue.getJobCountByTypes(state)).toBe(1), { timeout: 8000 });
	return (await queue.getJobs([state]))[0];
}

test.each(['anonymous', 'ordinary', 'read', 'suspended', 'expired'])('authorization applies before forwarding (%s)', async role => {
	const fields = { reportId };
	const expected = await callSource(fields, role);
	expect(await post(fields, actors[role]?.token ?? null)).toEqual({ status: expected.status, body: expected.body });
	expect(await snapshot()).toEqual({ saved: before, audit: [] });
	expect(await queue.getWaitingCount()).toBe(0);
});

test.each(['missing', 'unknown'])('scope denial precedes validation and lookup for a %s report ID', async kind => {
	const fields = kind === 'missing' ? {} : { reportId: makeId() };
	const expected = await callSource(fields, 'read');
	expect(expected.status).toBe(403);
	expect(await post(fields, actors.read.token)).toEqual({ status: expected.status, body: expected.body });
	expect(await snapshot()).toEqual({ saved: before, audit: [] });
	expect(await queue.getWaitingCount()).toBe(0);
});

test.each(['missing', 'bad-format', 'unknown', 'local', 'already-forwarded'])('rejects %s without enqueuing or writing an audit', async kind => {
	const fields = kind === 'missing' ? {} : { reportId: kind === 'bad-format' ? 'bad-id!' : kind === 'unknown' ? makeId() : reportId };
	if (kind === 'local') {
		await reports().update(reportId, { targetUserHost: null });
	} else if (kind === 'already-forwarded') {
		await reports().update(reportId, { forwarded: true });
	}
	const unchanged = await snapshot();
	const expected = await callSource(fields);
	const actual = await post(fields, actors.moderator.token);
	expect(actual.status).toBe(expected.status);
	if (expected.status !== 500) {
		expect(actual.body).toEqual(expected.body);
	} else {
		expect(actual.body.error.code).toBe('INTERNAL_ERROR');
	}
	expect(await snapshot()).toEqual(unchanged);
	expect(await queue.getWaitingCount()).toBe(0);
});

test('a PostgreSQL failure during system actor lookup occurs after forwarded was committed', async () => {
	const db = resources.dataSource;
	await db.query('ALTER TABLE system_account RENAME TO unavailable_system_account');
	try {
		const expected = await callSource();
		expect(expected).toMatchObject({ status: 500, diagnostic: 'QueryFailedError' });
		const saved = await snapshot();
		expect(saved).toEqual({ saved: { ...before, forwarded: true }, audit: [] });
		await resetForward();
		expect(await post({ reportId }, actors.moderator.token)).toMatchObject({ status: 500, body: { error: { code: 'INTERNAL_ERROR' } } });
		expect(await snapshot()).toEqual(saved);
		expect(await post({ reportId }, actors.moderator.token)).toMatchObject({ status: 500 });
		expect(await queue.getWaitingCount()).toBe(0);
	} finally {
		await db.query('ALTER TABLE unavailable_system_account RENAME TO system_account');
	}
});

test('a PostgreSQL failure saving forwarded prevents actor lookup, enqueue and audit', async () => {
	const db = resources.dataSource;
	await db.query('ALTER TABLE abuse_user_report ADD CONSTRAINT force_forward_failure CHECK (NOT forwarded) NOT VALID');
	try {
		const expected = await callSource();
		const actual = await post({ reportId }, actors.moderator.token);
		expect(expected).toMatchObject({ status: 500, diagnostic: 'QueryFailedError' });
		expect(actual.status).toBe(expected.status);
		expect(await snapshot()).toEqual({ saved: before, audit: [] });
		expect(await queue.getWaitingCount()).toBe(0);
	} finally {
		await db.query('ALTER TABLE abuse_user_report DROP CONSTRAINT force_forward_failure');
	}
});

test('Flag delivery uses the system actor and personal inbox, preserves the audit snapshot, and retries with the same bytes', async () => {
	const response = await post({ reportId }, actors.write.token);
	expect(response).toEqual({ status: 204, body: undefined });
	await drainHttpAppWork(app);
	const actual = await pendingJob('waiting');
	const actualSnapshot = await snapshot();
	const actor = await resources.dataSource.getRepository(MiSystemAccount).findOneByOrFail({ type: 'actor' });
	const key = await resources.dataSource.getRepository(MiUserKeypair).findOneByOrFail({ userId: actor.userId });
	const activity = JSON.parse(actual.data.content);
	expect(activity).toMatchObject({
		id: expect.stringMatching(/^http:\/\/example\.test\/[0-9a-f-]{36}$/),
		type: 'Flag', actor: `${database.config.url}/users/${actor.userId}`, object: uri, content: comment,
	});
	expect(Object.keys(activity)).toEqual(['@context', 'type', 'actor', 'content', 'object', 'id']);
	expect(actual.data).toMatchObject({ user: { id: actor.userId }, to: `${inbox.origin}${path}`, isSharedInbox: false });
	expect(actualSnapshot).toEqual({
		saved: { ...before, forwarded: true },
		audit: [{ userId: actors.moderator.id, type: 'forwardAbuseReport', info: { reportId, report: { ...before } } }],
	});

	await actual.remove();
	await resetForward();
	expect(await callSource({ reportId }, 'write')).toEqual(response);
	await source.drain();
	const expected = await pendingJob('waiting');
	expect(await snapshot()).toEqual(actualSnapshot);
	expect(actual.name).toBe(expected.name);
	expect(actual.opts).toMatchObject({
		attempts: expected.opts.attempts, backoff: expected.opts.backoff,
		removeOnComplete: expected.opts.removeOnComplete, removeOnFail: expected.opts.removeOnFail,
	});
	const digest = (body: string) => `SHA-256=${createHash('sha256').update(body).digest('base64')}`;
	expect(expected.data.digest).toBe(digest(expected.data.content));
	const sourceFlagId = JSON.parse(expected.data.content).id;
	expect(actual.data).toEqual({
		...expected.data,
		content: expected.data.content.replace(sourceFlagId, activity.id),
		digest: digest(actual.data.content),
	});

	await expected.remove();
	// Use the usual endpoint again for the payload exercised by the worker.
	await resetForward();
	inbox.respond(path, 503);
	const stop = await startQueueWorkers(resources, database.config, error => {
		throw error;
	});
	try {
		expect(await post({ reportId }, actors.write.token)).toEqual(response);
		const first = await pendingJob('delayed');
		expect(first.attemptsMade).toBe(1);
		expect(first.delay).toBeGreaterThanOrEqual(60000);
		expect(first.delay).toBeLessThanOrEqual(72000);
		await drainHttpAppWork(app);
		expect(await snapshot()).toEqual(actualSnapshot);
		expect(await post({ reportId }, actors.write.token)).toMatchObject({ status: 500 });
		inbox.respond(path, 202);
		await first.promote();
		const retried = await pendingJob('completed');
		expect(retried.id).toBe(first.id);
		expect(retried.attemptsMade).toBe(2);
		expect(retried.returnvalue).toBe('Success');
		expect(inbox.deliveries.map(item => ({
			path: item.path, body: item.body, keyId: item.keyId, verified: item.verify(key.publicKey),
		}))).toEqual(Array.from({ length: 2 }, () => ({
			path, body: first.data.content, keyId: `${database.config.url}/users/${actor.userId}#main-key`,
			verified: { signature: true, digest: true },
		})));
		expect(await snapshot()).toEqual(actualSnapshot);
	} finally {
		await stop();
	}
});

test('a missing personal inbox is a delivery no-op even with a shared inbox', async () => {
	await users().update(target, { inbox: null });
	try {
		expect(await callSource()).toEqual({ status: 204, body: undefined });
		await source.drain();
		const expected = await snapshot();
		expect(expected.saved.forwarded).toBe(true);
		expect(expected.audit).toHaveLength(1);
		await resetForward();
		expect(await post({ reportId }, actors.moderator.token)).toEqual({ status: 204, body: undefined });
		await drainHttpAppWork(app);
		expect(await snapshot()).toEqual(expected);
		expect(await queue.getWaitingCount()).toBe(0);
	} finally {
		await users().update(target, { inbox: `${inbox.origin}${path}` });
	}
});

test('a real Redis enqueue rejection preserves HTTP success, forwarded and the audit', async () => {
	const redis = await queue.getBackend().client;
	const id = queue.toKey('id');
	await redis.set(id, 'invalid-increment');
	try {
		expect(await callSource()).toEqual({ status: 204, body: undefined });
		await source.drain();
		expect(source.enqueueFailures).toEqual([expect.any(Error)]);
		const expected = await snapshot();
		expect(expected.saved.forwarded).toBe(true);
		expect(expected.audit).toHaveLength(1);
		await resetForward();
		expect(await post({ reportId }, actors.moderator.token)).toEqual({ status: 204, body: undefined });
		await drainHttpAppWork(app);
		expect(await snapshot()).toEqual(expected);
		expect(events).toContainEqual(expect.objectContaining({ event: 'abuse-report.delivery-enqueue-failed', reportId }));
		expect(await queue.getWaitingCount()).toBe(0);
		expect(await post({ reportId }, actors.moderator.token)).toMatchObject({ status: 500 });
	} finally {
		await redis.del(id);
	}
});

async function runConcurrentForwards<T>(request: () => Promise<T>) {
	const db = resources.dataSource;
	const lock = db.createQueryRunner();
	await lock.connect();
	await lock.startTransaction();
	const requests: Promise<T>[] = [];
	try {
		await lock.query('SELECT id FROM abuse_user_report WHERE id = $1 FOR UPDATE', [reportId]);
		requests.push(request(), request());
		// UPDATE が 2 件待機してから行ロックを解放し、両方の事前読取を転送前の状態に揃える。
		await vi.waitFor(async () => {
			const waiting = await db.query(
				'SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = $1 AND query LIKE $2',
				['Lock', 'UPDATE "abuse_user_report" SET "forwarded"%'],
			);
			expect(waiting).toHaveLength(2);
		}, { timeout: 5000 });
	} finally {
		await lock.rollbackTransaction();
		await lock.release();
		await Promise.allSettled(requests);
	}
	return Promise.all(requests);
}

test('both concurrent forwards enqueue distinct Flags and audit the same prior report as upstream', async () => {
	await resources.federationKeys.ensureSystemAccount('actor');
	const expected = await runConcurrentForwards(() => callSource());
	expect(expected).toEqual(Array.from({ length: 2 }, () => ({ status: 204, body: undefined })));
	await source.drain();

	const upstream = await snapshot();
	expect(upstream.saved).toEqual({ ...before, forwarded: true });
	expect(upstream.audit).toEqual(Array.from({ length: 2 }, () => ({
		userId: actors.moderator.id, type: 'forwardAbuseReport', info: { reportId, report: { ...before } },
	})));
	const upstreamJobs = await queue.getJobs(['waiting']);
	expect(upstreamJobs).toHaveLength(2);
	expect(new Set(upstreamJobs.map(job => JSON.parse(job.data.content).id)).size).toBe(2);

	await queue.drain();
	await resetForward();

	expect(await runConcurrentForwards(() => post({ reportId }, actors.moderator.token))).toEqual(expected);
	await drainHttpAppWork(app);
	expect(await snapshot()).toEqual(upstream);
	const jobs = await queue.getJobs(['waiting']);
	expect(jobs).toHaveLength(2);
	expect(new Set(jobs.map(job => JSON.parse(job.data.content).id)).size).toBe(2);
});
