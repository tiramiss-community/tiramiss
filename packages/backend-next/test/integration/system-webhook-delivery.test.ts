/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { once } from 'node:events';
import { createServer } from 'node:http';
import { MiAccessToken, MiSystemWebhook } from 'backend-upstream/entities';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { startQueueWorkers } from '../../src/composition/queue-workers.js';
import { systemWebhookEventTypes } from '../../src/modules/system-webhook/public.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { createTestLogger } from '../helpers/logger.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import { createPinnedSystemWebhookDelivery } from '../helpers/system-webhook-source.js';
import type { StoredSystemWebhookJob } from '../../src/platform/job-queue/system-webhook.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let seed: Awaited<ReturnType<typeof seedRoleHttp>>;
let app: ReturnType<typeof createBackendHttpApp>;
let listener: Awaited<ReturnType<typeof listenHttp>>;
let queue: Queue<StoredSystemWebhookJob>;
let httpUrl: string;
let externalUrl: string;
const received: { path: string; headers: NodeJS.Dict<string | string[]>; body: Record<string, unknown> }[] = [];
const logs: string[] = [];
const fake = createServer(async (request, response) => {
	let body = '';
	for await (const chunk of request) {
		body += chunk;
	}
	received.push({ path: request.url!, headers: request.headers, body: JSON.parse(body) });
	if (request.url === '/network') {
		request.socket.destroy();
		return;
	}
	const statuses = new Map([['/test-failed', 503], ['/unrecoverable', 400], ['/retry', 429]]);
	const status = request.url === '/retry' && received.filter(item => item.path === '/retry').length > 1 ? 204 : statuses.get(request.url!) ?? 204;
	response.writeHead(status).end();
});

beforeAll(async () => {
	database = await createTestDatabase();
	database.config.outboundHttp.allowedPrivateNetworks = ['127.0.0.0/8'];
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createTestLogger('system-webhook-delivery', line => logs.push(line)));
	seed = await seedRoleHttp(resources.dataSource);
	queue = new Queue('systemWebhookDeliver', baseQueueOptions(database.config.redisForJobQueue, 'systemWebhookDeliver', 5000));
	app = createBackendHttpApp(resources, database.config);
	listener = await listenHttp(app, { port: 0 });
	httpUrl = `http://127.0.0.1:${(listener.address() as { port: number }).port}`;
	fake.listen(0, '127.0.0.1');
	await once(fake, 'listening');
	externalUrl = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
});

afterAll(async () => {
	if (listener) {
		await closeHttp(listener);
	}
	if (app) {
		await drainHttpAppWork(app);
	}
	if (queue) {
		await queue.obliterate({ force: true });
		await queue.close();
	}
	fake.close();
	await resources?.close();
	await database?.close();
});

function call(operation: string, input: object, token: string | null = seed.actors.moderator.token) {
	return fetch(`${httpUrl}/api/admin/system-webhook/${operation}`, {
		method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, i: token }),
	});
}

function worker() {
	return startQueueWorkers(resources, database.config, error => {
		throw error;
	});
}

async function seedHook(path: string, options: Partial<MiSystemWebhook> = {}) {
	const row = {
		id: seed.codec.newId(), name: path, url: externalUrl + path, secret: 'original-secret',
		isActive: true, on: ['userCreated'] as MiSystemWebhook['on'], ...options,
	};
	await resources.dataSource.getRepository(MiSystemWebhook).insert(row);
	await resources.publishInternalEvent('systemWebhookCreated', row);
	return row;
}

test('usual producer selects subscribed active destinations and sends the captured settings even after a shared update', async () => {
	const target = await seedHook('/snapshot');
	const inactive = await seedHook('/inactive', { isActive: false });
	const otherEvent = await seedHook('/mismatch', { on: ['abuseReport'] });
	const excluded = await seedHook('/excluded');
	await vi.waitFor(async () => expect((await resources.systemWebhooks.readActive()).map(hook => hook.id)).toContain(excluded.id));

	const content = { id: seed.actors.ordinary.id, username: 'fixture' };
	await resources.enqueueSystemWebhook({ type: 'userCreated', content }, { excludes: [excluded.id] });
	const [job, ...others] = await queue.getJobs(['waiting']);
	expect(others).toEqual([]);
	expect(job!.data.eventId).toMatch(/^[0-9a-f-]{36}$/);
	const pinned = createPinnedSystemWebhookDelivery([target, inactive, otherEvent, excluded], job!.data.createdAt, job!.data.eventId);
	await pinned.enqueue('userCreated', content, [excluded.id]);
	expect(pinned.jobs).toHaveLength(1);
	expect(job).toMatchObject(pinned.jobs[0]);

	const updated = { ...target, url: externalUrl + '/updated', secret: 'changed-secret', isActive: false };
	expect((await call('update', updated)).status).toBe(200);
	await vi.waitFor(async () => expect((await resources.systemWebhooks.readActive()).map(hook => hook.id)).not.toContain(target.id));
	const stop = await worker();
	try {
		await vi.waitFor(async () => expect(await job!.getState()).toBe('completed'));
		const [request] = received.filter(item => item.body.eventId === job!.data.eventId);
		expect(request).toMatchObject({
			path: '/snapshot', headers: {
				'user-agent': 'Misskey-Hooks', 'x-misskey-host': new URL(database.config.url).host,
				'x-misskey-hook-id': target.id, 'x-misskey-hook-secret': target.secret, 'content-type': 'application/json',
			},
		});
		expect(request!.body).toEqual({
			server: database.config.url, hookId: target.id, eventId: job!.data.eventId,
			createdAt: job!.data.createdAt, type: 'userCreated', body: content,
		});
		await vi.waitFor(async () => expect(await resources.dataSource.getRepository(MiSystemWebhook).findOneBy({ id: target.id })).toMatchObject({
			latestSentAt: expect.any(Date), latestStatus: 204, url: updated.url, secret: updated.secret,
		}));
	} finally {
		await stop();
	}
});

test('test endpoint authorizes native moderators and sends each fixed sample with one attempt', async () => {
	const target = await seedHook('/test', { isActive: false, on: [] });
	await resources.dataSource.getRepository(MiAccessToken).insert({
		id: seed.codec.newId(), userId: seed.actors.moderator.id, token: 'system-webhook-read-token',
		hash: 'system-webhook-read-token', permission: ['read:admin:system-webhook'],
	});
	const input = { webhookId: target.id, type: 'userCreated' };
	for (const [token, status, code] of [
		[null, 400, 'ACCESS_DENIED'],
		[seed.actors.ordinary.token, 403, 'ROLE_PERMISSION_DENIED'],
		['system-webhook-read-token', 400, 'ACCESS_DENIED'],
	] as const) {
		const denied = await call('test', input, token);
		expect(denied.status).toBe(status);
		expect(await denied.json()).toHaveProperty('error.code', code);
	}
	const missing = await call('test', { ...input, webhookId: seed.codec.newId() });
	expect(missing.status).toBe(400);
	expect(await missing.json()).toEqual({ error: {
		message: 'No such webhook.', code: 'NO_SUCH_WEBHOOK', id: '0c52149c-e913-18f8-5dc7-74870bfe0cf9', kind: 'client',
	} });
	expect((await call('test', { ...input, type: 'note' })).status).toBe(400);
	expect((await call('test', { ...input, override: { secret: null } })).status).toBe(400);
	expect(await queue.getJobs(['waiting'])).toEqual([]);

	for (const type of systemWebhookEventTypes) {
		const override = type === 'abuseReport' ? { url: externalUrl + '/test-failed' }
			: type === 'userCreated' ? { secret: '' } : undefined;
		const params = { webhookId: target.id, type, override };
		const response = await call('test', params);
		expect(response.status).toBe(204);
		const job = await vi.waitFor(async () => {
			const match = (await queue.getJobs(['waiting'])).find(item => item.data.type === type);
			expect(match).toBeDefined();
			return match!;
		});
		const pinned = createPinnedSystemWebhookDelivery([target], job.data.createdAt, job.data.eventId);
		expect(pinned.meta).toMatchObject({ secure: true, requireCredential: true, requireModerator: true, kind: 'read:admin:system-webhook', limit: { duration: 900000, max: 60 } });
		await pinned.test(params);
		expect(pinned.jobs).toHaveLength(1);
		expect(job).toMatchObject(pinned.jobs[0]);
	}
	const stop = await worker();
	try {
		await vi.waitFor(async () => {
			expect((await queue.getJobs(['completed'])).filter(job => job.data.webhookId === target.id)).toHaveLength(4);
			const failed = (await queue.getJobs(['failed'])).find(job => job.data.webhookId === target.id);
			expect(failed).toMatchObject({ attemptsMade: 1, data: { type: 'abuseReport', webhookId: target.id } });
		});
		expect(received.filter(item => item.body.hookId === target.id)).toHaveLength(5);
		expect(await resources.dataSource.getRepository(MiSystemWebhook).findOneBy({ id: target.id })).toMatchObject(target);
	} finally {
		await stop();
	}
});

test('network and HTTP failure classification drives BullMQ and records the status of each attempt', async () => {
	const retry = await seedHook('/retry');
	const terminal = await seedHook('/unrecoverable');
	const network = await seedHook('/network');
	await vi.waitFor(async () => expect((await resources.systemWebhooks.readActive()).map(hook => hook.id)).toEqual(expect.arrayContaining([retry.id, terminal.id, network.id])));
	await resources.enqueueSystemWebhook({ type: 'userCreated', content: { id: 'event' } }, { excludes: (await resources.systemWebhooks.readActive()).filter(hook => ![retry.id, terminal.id, network.id].includes(hook.id)).map(hook => hook.id) });
	const jobs = await queue.getJobs(['waiting']);
	const retryJob = jobs.find(job => job.name === retry.id)!;
	const terminalJob = jobs.find(job => job.name === terminal.id)!;
	const networkJob = jobs.find(job => job.name === network.id)!;
	const stop = await worker();
	try {
		const rows = resources.dataSource.getRepository(MiSystemWebhook);
		for (const [job, state, status] of [[retryJob, 'delayed', 429], [terminalJob, 'failed', 400], [networkJob, 'delayed', 1]] as const) {
			await vi.waitFor(async () => {
				expect(await job.getState()).toBe(state);
				expect(await queue.getJob(job.id!)).toMatchObject({ attemptsMade: 1 });
				expect(await rows.findOneBy({ id: job.name })).toMatchObject({ latestSentAt: expect.any(Date), latestStatus: status });
			});
		}
		expect((await queue.getJob(retryJob.id!))!.delay).toBeGreaterThanOrEqual(60000);
		await retryJob.changeDelay(10);
		await vi.waitFor(async () => expect(await retryJob.getState()).toBe('completed'));
		expect(await queue.getJob(retryJob.id!)).toMatchObject({ attemptsMade: 2, returnvalue: 'Success' });
		await vi.waitFor(async () => expect(await rows.findOneBy({ id: retry.id })).toMatchObject({ latestStatus: 204 }));
		const attempts = received.filter(item => item.path === '/retry');
		expect(attempts).toHaveLength(2);
		expect(attempts[1]).toEqual(attempts[0]);
	} finally {
		await stop();
	}
});

test('shutdown waits for a blocked result write while a rejected write leaves delivery successful', async () => {
	const target = await seedHook('/partial-completion', { isActive: false });
	const control = resources.dataSource.createQueryRunner();
	const stop = await worker();
	try {
		await control.query(`CREATE FUNCTION reject_delivery_status() RETURNS trigger LANGUAGE plpgsql AS $$
			BEGIN
				PERFORM pg_advisory_xact_lock(353);
				RAISE EXCEPTION 'fixture result write rejected';
			END
		$$`);
		await control.query('CREATE TRIGGER reject_delivery_status BEFORE UPDATE OF "latestStatus" ON system_webhook FOR EACH ROW EXECUTE FUNCTION reject_delivery_status()');
		await control.startTransaction();
		await control.query('SELECT pg_advisory_xact_lock(353)');
		expect((await call('test', { webhookId: target.id, type: 'userCreated' })).status).toBe(204);
		await vi.waitFor(async () => expect((await queue.getJobs(['completed'])).find(job => job.data.webhookId === target.id)).toMatchObject({ attemptsMade: 1, returnvalue: 'Success' }));
		expect(received.filter(item => item.path === '/partial-completion')).toHaveLength(1);
		await vi.waitFor(async () => {
			const waitingForLock = await resources.dataSource.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE 'UPDATE%system_webhook%'");
			expect(waitingForLock).toHaveLength(1);
		});
		const stopped = vi.fn();
		const stopping = stop().then(stopped);
		await Promise.race([stopping, new Promise(resolve => setTimeout(resolve, 80))]);
		expect(stopped).not.toHaveBeenCalled();
		await control.rollbackTransaction();
		await stopping;
		expect(logs.join('\n')).toContain('system-webhook.status-update-failed');
		expect(await resources.dataSource.getRepository(MiSystemWebhook).findOneBy({ id: target.id })).toMatchObject({ latestStatus: null, latestSentAt: null });
	} finally {
		if (control.isTransactionActive) {
			await control.rollbackTransaction();
		}
		await control.query('DROP TRIGGER IF EXISTS reject_delivery_status ON system_webhook');
		await control.query('DROP FUNCTION IF EXISTS reject_delivery_status()');
		await control.release();
		await stop();
	}
});

test('production test endpoint enforces its per-user quota before validation', async () => {
	vi.stubEnv('NODE_ENV', 'production');
	const production = createBackendHttpApp(resources, database.config);
	try {
		for (let index = 0; index < 60; index++) {
			const response = await production.request('/api/admin/system-webhook/test', {
				method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: seed.actors.administrator.token }),
			});
			expect(response.status).toBe(400);
			expect(await response.json()).toHaveProperty('error.code', 'INVALID_PARAM');
		}
		const denied = await production.request('/api/admin/system-webhook/test', {
			method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: seed.actors.administrator.token }),
		});
		expect(denied.status).toBe(429);
		expect(await denied.json()).toHaveProperty('error.code', 'RATE_LIMIT_EXCEEDED');
		expect(denied.headers.get('Retry-After')).not.toBeNull();
	} finally {
		vi.unstubAllEnvs();
		await drainHttpAppWork(production);
	}
});
