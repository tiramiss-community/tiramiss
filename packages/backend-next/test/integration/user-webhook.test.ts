/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { MiMeta, MiUser, MiUserProfile, MiWebhook } from 'backend-upstream/entities';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createOutboundHttpClient } from '../../src/composition/outbound-http.js';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { createUserWebhookProcessor, USER_WEBHOOK_DELIVER } from '../../src/platform/job-queue/user-webhook.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { inspectQueueHandoff } from '../../src/platform/job-queue/handoff.js';
import { openUserWebhooks } from '../../src/platform/user-webhooks.js';
import { createTestDatabase } from '../helpers/database.js';
import { openBusinessJobProducers, openUserWebhookWorker } from '../helpers/business-jobs.js';
import type { UserWebhookEvent } from '../../src/platform/job-queue/user-webhook.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let source: ReturnType<typeof createDataSource>;
let server: ReturnType<typeof createServer>;
let url: string;
const requests: { headers: any; body: any; path: string | undefined }[] = [];
let responseStatus = 204;
const statusByPath = new Map<string | undefined, number>();

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	source = createDataSource(database.config.database);
	await source.initialize();
	server = createServer(async (req, res) => {
		let body = '';
		for await (const chunk of req) {
			body += chunk;
		}
		requests.push({ headers: req.headers, body: JSON.parse(body), path: req.url });
		res.writeHead(statusByPath.get(req.url) ?? responseStatus).end();
	});
	server.listen(0, '127.0.0.1'); await once(server, 'listening');
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}/hook`;
});
afterAll(async () => {
	server?.close(); await source?.destroy(); await database?.close();
});

test('real queue retains a captured hook through disable/delete and retries transient response', async () => {
	await source.getRepository(MiUser).insert({ id: 'owner', username: 'owner', usernameLower: 'owner' });
	await source.getRepository(MiWebhook).insert({ id: 'hook', userId: 'owner', name: 'hook', active: true, on: ['note'], url, secret: 'secret' });
	const logger = createLogger('webhook-test', () => {});
	const connection = { redis: database.config.redisForJobQueue, connectTimeoutMs: 10000, logger };
	const queue = openBusinessJobProducers({ ...connection, onLost: () => {} });
	await queue.ready();
	const hooks = await openUserWebhooks({ manager: source.manager, redis: database.config.redisForPubsub, url: database.config.url, timeoutMs: 10000, enqueue: queue.enqueueWebhook });
	const inspect = new Queue(USER_WEBHOOK_DELIVER, baseQueueOptions(connection.redis, USER_WEBHOOK_DELIVER, 10000));
	const processor = createUserWebhookProcessor({
		send: createOutboundHttpClient(database.config).send, url: database.config.url,
		update: async (id, status) => {
			await source.getRepository(MiWebhook).update({ id }, { latestSentAt: new Date(), latestStatus: status });
		}, report: () => {},
	});
	let stop: (() => Promise<void>) | undefined;
	try {
		await hooks.enqueue('owner', { type: 'note', content: { note: { id: 'saved' } } });
		await source.getRepository(MiWebhook).delete({ id: 'hook' });
		responseStatus = 429;
		stop = await openUserWebhookWorker({ ...connection, process: processor.process, reportFailure: error => {
			throw error;
		} });
		await vi.waitFor(async () => expect(await inspect.getDelayedCount()).toBe(1));
		const delayed = await inspect.getDelayed();
		expect(delayed[0].attemptsMade).toBe(1);
		responseStatus = 204;
		await delayed[0].promote();
		await vi.waitFor(async () => expect(await inspect.getCompletedCount()).toBe(1));
		expect(requests).toHaveLength(2);
		expect(requests[0].headers['x-misskey-hook-secret']).toBe('secret');
		expect(requests[0].body).toEqual(requests[1].body);
		expect(requests[0].body).toMatchObject({ hookId: 'hook', userId: 'owner', type: 'note', body: { note: { id: 'saved' } } });
	} finally {
		await stop?.(); await processor.idle(); await hooks.close(); await queue.close(); await inspect.close();
	}
});

test('new producer matches all seven pinned queue envelopes and delivers follow retries and terminal responses', async () => {
	const types = ['note', 'reply', 'renote', 'mention', 'follow', 'unfollow', 'followed'] as const;
	const observations = JSON.parse(readFileSync(new URL('../../../../docs/superpowers/compatibility/queue-handoff/observations.json', import.meta.url), 'utf8')) as {
		fixtures: { id: string; jobs: { data: UserWebhookEvent & { createdAt: number; eventId: string }; opts: object }[] }[];
	};
	const expected = types.map(type => observations.fixtures.find(fixture => fixture.id === `webhook-${type}`)!.jobs[0]);
	const users = source.getRepository(MiUser);
	const webhooks = source.getRepository(MiWebhook);
	const userId = 'all-events-owner';
	await users.insert([
		{ id: userId, username: userId, usernameLower: userId },
		{ id: 'other-owner', username: 'other-owner', usernameLower: 'other-owner' },
	]);
	const hooksByType = types.map(type => ({ id: `all-events-${type}`, userId, name: type, active: true, on: [type], url: `${url}/${type}`, secret: `old-${type}` }));
	await webhooks.insert([
		...hooksByType,
		{ ...hooksByType[4], id: 'inactive-follow', active: false },
		{ ...hooksByType[4], id: 'other-follow', userId: 'other-owner' },
		{ ...hooksByType[4], id: 'reaction-only', on: ['reaction'] },
	]);
	const redis = { ...database.config.redisForJobQueue, prefix: `${database.config.redisForJobQueue.prefix}-new-producer` };
	const connection = { redis, connectTimeoutMs: 10000, logger: createLogger('webhook-test', () => {}) };
	const queue = openBusinessJobProducers({ ...connection, onLost: () => {} });
	const inspect = new Queue(USER_WEBHOOK_DELIVER, baseQueueOptions(redis, USER_WEBHOOK_DELIVER, 10000));
	const report = vi.fn();
	const processor = createUserWebhookProcessor({
		send: createOutboundHttpClient(database.config).send, url: database.config.url,
		update: async (id, status) => {
			await webhooks.update({ id }, { latestSentAt: new Date(), latestStatus: status });
		},
		report,
	});
	let hooks: Awaited<ReturnType<typeof openUserWebhooks>> | undefined;
	let stop: (() => Promise<void>) | undefined;
	const firstRequest = requests.length;
	try {
		await queue.ready();
		hooks = await openUserWebhooks({ manager: source.manager, redis: database.config.redisForPubsub, url: database.config.url, timeoutMs: 10000, enqueue: queue.enqueueWebhook });
		const earliest = Date.now();
		for (const { data: { type, content } } of expected) {
			// Keep the event/payload pairing from the pinned fixture as the producer input.
			await hooks.enqueue(userId, { type, content } as UserWebhookEvent);
		}
		await hooks.close();
		await queue.close();
		const handoff = await inspectQueueHandoff({ redis, connectTimeoutMs: 10000 });
		expect(handoff.ready).toBe(true);
		expect(handoff.queues.find(queue => queue.queue === USER_WEBHOOK_DELIVER)?.counts.wait).toBe(types.length);
		const waiting = await inspect.getWaiting();
		expect(waiting).toHaveLength(types.length);
		expect(new Set(waiting.map(job => job.data.eventId)).size).toBe(types.length);
		for (const [index, hook] of hooksByType.entries()) {
			const job = waiting.find(candidate => candidate.name === hook.id)!;
			expect(job.data).toEqual({ ...expected[index].data, webhookId: hook.id, userId, to: hook.url, secret: hook.secret, createdAt: expect.any(Number), eventId: expect.stringMatching(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/) });
			expect(job.data.createdAt).toBeGreaterThanOrEqual(earliest);
			expect(job.data.createdAt).toBeLessThanOrEqual(Date.now());
			expect(job.opts).toMatchObject(expected[index].opts);
		}
		await webhooks.update({ userId }, { url: `${url}/new-settings`, secret: 'new-secret', active: false });
		statusByPath.set('/hook/unfollow', 429);
		statusByPath.set('/hook/followed', 400);
		stop = await openUserWebhookWorker({ ...connection, process: processor.process, reportFailure: error => {
			throw error;
		} });
		await vi.waitFor(async () => {
			expect(await inspect.getJobCounts('completed', 'delayed', 'failed')).toEqual({ completed: 5, delayed: 1, failed: 1 });
			const records = await webhooks.findBy({ userId });
			for (const { id, name } of hooksByType) {
				const row = records.find(row => row.id === id)!;
				expect(row.latestStatus).toBe(name === 'unfollow' ? 429 : name === 'followed' ? 400 : 204);
				expect(row.latestSentAt?.getTime()).toBeGreaterThanOrEqual(earliest);
			}
		});
		const [retry] = await inspect.getDelayed();
		const [terminal] = await inspect.getFailed();
		expect(retry).toMatchObject({ attemptsMade: 1, data: { type: 'unfollow' } });
		expect(retry.delay).toBeGreaterThanOrEqual(60000);
		expect(terminal).toMatchObject({ attemptsMade: 1, data: { type: 'followed' } });
		const firstAttempt = await webhooks.findOneByOrFail({ id: retry.name });
		await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(firstAttempt.latestSentAt!.getTime()));
		statusByPath.set('/hook/unfollow', 204);
		await retry.promote();
		await vi.waitFor(async () => {
			const finished = await inspect.getJob(retry.id!);
			expect(await finished?.getState()).toBe('completed');
			expect(finished?.attemptsMade).toBe(2);
			const row = await webhooks.findOneByOrFail({ id: retry.name });
			expect(row.latestStatus).toBe(204);
			expect(row.latestSentAt?.getTime()).toBeGreaterThan(firstAttempt.latestSentAt!.getTime());
		});
		const deliveries = requests.slice(firstRequest);
		expect(deliveries).toHaveLength(types.length + 1);
		for (const job of waiting) {
			const received = deliveries.filter(request => request.body.eventId === job.data.eventId);
			expect(received).toHaveLength(job.data.type === 'unfollow' ? 2 : 1);
			for (const request of received) {
				expect(request.path).toBe(`/hook/${job.data.type}`);
				expect(request.headers).toMatchObject({ 'user-agent': 'Misskey-Hooks', 'x-misskey-host': new URL(database.config.url).host, 'x-misskey-hook-id': job.name, 'x-misskey-hook-secret': job.data.secret, 'content-type': 'application/json' });
				expect(request.body).toEqual({ server: database.config.url, hookId: job.name, userId, createdAt: job.data.createdAt, eventId: job.data.eventId, type: job.data.type, body: job.data.content });
			}
		}
		await processor.idle();
		expect(report).not.toHaveBeenCalled();
	} finally {
		await stop?.();
		await processor.idle();
		await hooks?.close();
		await queue.close();
		await inspect.close();
		statusByPath.clear();
	}
});

test('while connected, the lazy hook cache changes only after internal update and delete messages', async () => {
	await source.getRepository(MiWebhook).insert({ id: 'cache-hook', userId: 'owner', name: 'cache', active: true, on: ['note'], url, secret: 'old' });
	const observed: string[] = [];
	const hooks = await openUserWebhooks({ manager: source.manager, redis: database.config.redisForPubsub, url: database.config.url, timeoutMs: 10000, enqueue: async hook => {
		observed.push(hook.secret);
	} });
	const publisher = new Redis(database.config.redisForPubsub);
	const publish = (type: string, body: object) => publisher.publish(new URL(database.config.url).host, JSON.stringify({ channel: 'internal', message: { type, body } }));
	try {
		await hooks.enqueue('owner', { type: 'note', content: { note: {} } });
		const before = await source.getRepository(MiWebhook).findOneByOrFail({ id: 'cache-hook' });
		await publish('webhookCreated', { ...before, secret: 'created-after-read' });
		await vi.waitFor(async () => {
			observed.length = 0;
			await hooks.enqueue('owner', { type: 'note', content: { note: {} } });
			expect(observed).toEqual(['created-after-read']);
		});
		await hooks.enqueue('other', { type: 'note', content: { note: {} } });
		await hooks.enqueue('owner', { type: 'reply', content: { note: {} } });
		await source.getRepository(MiWebhook).update({ id: 'cache-hook' }, { active: false, secret: 'new' });
		await hooks.enqueue('owner', { type: 'note', content: { note: {} } });
		expect(observed).toEqual(['created-after-read', 'created-after-read']);
		const row = await source.getRepository(MiWebhook).findOneByOrFail({ id: 'cache-hook' });
		await publish('webhookUpdated', row);
		await vi.waitFor(async () => {
			observed.length = 0;
			await hooks.enqueue('owner', { type: 'note', content: { note: {} } });
			expect(observed).toEqual([]);
		});
		await publish('webhookUpdated', { ...row, active: true });
		await vi.waitFor(async () => {
			observed.length = 0;
			await hooks.enqueue('owner', { type: 'note', content: { note: {} } });
			expect(observed).toEqual(['new']);
		});
		await publish('webhookDeleted', row);
		await vi.waitFor(async () => {
			observed.length = 0;
			await hooks.enqueue('owner', { type: 'note', content: { note: {} } });
			expect(observed).toEqual([]);
		});
		await publish('webhookCreated', { ...row, active: true, secret: 'created' });
		await vi.waitFor(async () => {
			observed.length = 0;
			await hooks.enqueue('owner', { type: 'note', content: { note: {} } });
			expect(observed).toEqual(['created']);
		});
	} finally {
		await hooks.close(); publisher.disconnect();
	}
});

test('reconnecting the subscriber reloads disabled, deleted and changed hooks without internal messages', async () => {
	await source.getRepository(MiUser).insert({ id: 'reconnect-owner', username: 'reconnect', usernameLower: 'reconnect' });
	const row = { userId: 'reconnect-owner', name: 'reconnect', active: true, on: ['note' as const], url, secret: 'old' };
	await source.getRepository(MiWebhook).insert([
		{ ...row, id: 'reconnect-disabled' },
		{ ...row, id: 'reconnect-deleted' },
		{ ...row, id: 'reconnect-changed' },
	]);
	const observed: { id: string; secret: string }[] = [];
	const hooks = await openUserWebhooks({ manager: source.manager, redis: database.config.redisForPubsub, url: database.config.url, timeoutMs: 10000, enqueue: async hook => {
		observed.push({ id: hook.id, secret: hook.secret });
	} });
	const control = new Redis(database.config.redisForPubsub);
	const subscriberIds = async () => {
		const clients = await control.client('LIST') as string;
		return clients.split('\n').filter(line => /\bsub=1\b/.test(line)).map(line => /\bid=(\d+)/.exec(line)![1]);
	};
	try {
		await hooks.enqueue('reconnect-owner', { type: 'note', content: { note: {} } });
		expect(observed).toHaveLength(3);
		await source.getRepository(MiWebhook).update({ id: 'reconnect-disabled' }, { active: false });
		await source.getRepository(MiWebhook).delete({ id: 'reconnect-deleted' });
		await source.getRepository(MiWebhook).update({ id: 'reconnect-changed' }, { secret: 'new' });
		const oldIds = await subscriberIds();
		expect(oldIds).toHaveLength(1);
		await control.client('KILL', 'ID', oldIds[0]);
		await vi.waitFor(async () => {
			const current = await subscriberIds();
			expect(current).toHaveLength(1);
			expect(current[0]).not.toBe(oldIds[0]);
		}, { timeout: 10000 });
		observed.length = 0;
		await hooks.enqueue('reconnect-owner', { type: 'note', content: { note: {} } });
		expect(observed).toEqual([{ id: 'reconnect-changed', secret: 'new' }]);
	} finally {
		await hooks.close();
		control.disconnect();
	}
});

test('settings changed through HTTP affect future note delivery and leave queued snapshots intact', async () => {
	const config = {
		...database.config,
		url: 'http://webhook-settings-delivery.test',
		redisForJobQueue: { ...database.config.redisForJobQueue, prefix: `${database.config.redisForJobQueue.prefix}-settings` },
	};
	const logger = createLogger('webhook-settings-delivery', () => {});
	const resources = await connectResources(config, logger);
	const app = createBackendHttpApp(resources, config);
	const ids = createIdCodec(config.id);
	const userId = ids.newId(Date.now());
	const token = 'deliverysettings';
	const queue = new Queue(USER_WEBHOOK_DELIVER, baseQueueOptions(config.redisForJobQueue, USER_WEBHOOK_DELIVER, 10000));
	const subscriber = new Redis(config.redisForPubsub);
	const processor = createUserWebhookProcessor({
		send: createOutboundHttpClient(config).send,
		url: config.url,
		update: async (id, status) => {
			await source.getRepository(MiWebhook).update({ id }, { latestStatus: status, latestSentAt: new Date() });
		},
		report: () => {},
	});
	const messages: { channel: string; message: { type: string; body: { id: string } } }[] = [];
	let listener: Awaited<ReturnType<typeof listenHttp>> | undefined;
	let stop: (() => Promise<void>) | undefined;
	try {
		await source.getRepository(MiUser).insert({ id: userId, username: 'deliverysettings', usernameLower: 'deliverysettings', token });
		await source.getRepository(MiUserProfile).insert({ userId });
		await source.getRepository(MiMeta).insert({ id: 'singleton' });
		subscriber.on('message', (_channel, value) => messages.push(JSON.parse(value)));
		await subscriber.subscribe(new URL(config.url).host);
		listener = await listenHttp(app, { port: 0 });
		const base = `http://127.0.0.1:${(listener.address() as { port: number }).port}`;
		const request = (path: string, body: object) => fetch(`${base}/api/${path}`, {
			method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
			body: JSON.stringify(body),
		});
		const note = async (text: string, expectedJobs: number) => {
			const response = await request('notes/create', { text, localOnly: true });
			expect(response.status).toBe(200);
			const { createdNote } = await response.json();
			await resources.notePostSave.idle();
			expect(await queue.getWaitingCount()).toBe(expectedJobs);
			return createdNote.id;
		};
		const change = async (operation: string, body: object, event: string, expectedStatus: number) => {
			const firstMessage = messages.length;
			const response = await request(`i/webhooks/${operation}`, body);
			expect(response.status).toBe(expectedStatus);
			await vi.waitFor(() => expect(messages.slice(firstMessage).some(item => item.channel === 'internal' && item.message.type === event)).toBe(true));
			return response;
		};

		await note('loads the active settings cache', 0);
		const created = await change('create', { name: 'fixture', on: ['note'], url: `${url}/before-settings`, secret: 'original' }, 'webhookCreated', 200);
		const { id: webhookId } = await created.json();
		const first = await note('old configuration', 1);
		await change('update', { webhookId, on: ['note', 'reaction'], url: `${url}/after-settings`, secret: 'changed' }, 'webhookUpdated', 204);
		const second = await note('new configuration', 2);
		await change('update', { webhookId, active: false }, 'webhookUpdated', 204);
		await note('disabled', 2);
		await change('update', { webhookId, active: true, on: ['reaction'] }, 'webhookUpdated', 204);
		await note('reaction-only configuration', 2);
		await change('delete', { webhookId }, 'webhookDeleted', 204);
		await note('deleted', 2);

		const waiting = await queue.getWaiting();
		expect(waiting.map(job => job.data)).toEqual(expect.arrayContaining([
			expect.objectContaining({ webhookId, to: `${url}/before-settings`, secret: 'original', type: 'note', content: { note: expect.objectContaining({ id: first }) } }),
			expect.objectContaining({ webhookId, to: `${url}/after-settings`, secret: 'changed', type: 'note', content: { note: expect.objectContaining({ id: second }) } }),
		]));
		expect(await source.getRepository(MiWebhook).findOneBy({ id: webhookId })).toBeNull();

		const firstRequest = requests.length;
		stop = await openUserWebhookWorker({ redis: config.redisForJobQueue, connectTimeoutMs: 10000, logger, process: processor.process, reportFailure: error => {
			throw error;
		} });
		await vi.waitFor(async () => expect(await queue.getCompletedCount()).toBe(2));
		expect(requests.slice(firstRequest).map(delivery => ({
			path: delivery.path, secret: delivery.headers['x-misskey-hook-secret'], noteId: delivery.body.body.note.id,
		}))).toEqual(expect.arrayContaining([
			{ path: '/hook/before-settings', secret: 'original', noteId: first },
			{ path: '/hook/after-settings', secret: 'changed', noteId: second },
		]));
	} finally {
		subscriber.disconnect();
		await stop?.();
		await processor.idle();
		await queue.close();
		if (listener) {
			await closeHttp(listener);
			await drainHttpAppWork(app);
		}
		await resources.close();
	}
});
