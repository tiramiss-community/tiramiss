/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { MiAccessToken, MiWebhook } from 'backend-upstream/entities';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { startQueueWorkers } from '../../src/composition/queue-workers.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { USER_WEBHOOK_DELIVER } from '../../src/platform/job-queue/user-webhook.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import type { IncomingHttpHeaders, Server } from 'node:http';
import type { StoredUserWebhookJob } from '../../src/platform/job-queue/user-webhook.js';

const fixture = new URL('../../../../docs/superpowers/compatibility/user-webhook/test-delivery/', import.meta.url);
const corpus = JSON.parse(readFileSync(new URL('corpus.json', fixture), 'utf8')) as {
	now: string;
	hook: Pick<MiWebhook, 'id' | 'active' | 'on' | 'url' | 'secret'>;
	cases: { id: string; input: { webhookId: string; override?: { url?: string } }; actor?: string }[];
};
const observations = JSON.parse(readFileSync(new URL('observations.json', fixture), 'utf8')) as {
	access: { limit: { max: number } };
	cases: {
		id: string;
		status: number;
		error?: object;
		job?: { data: StoredUserWebhookJob; opts: object };
		delivery?: { url: string; method: string; headers: Record<string, string>; body: object };
		result?: string;
		update?: { latestStatus: number };
	}[];
};

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let seed: Awaited<ReturnType<typeof seedRoleHttp>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let sink: Server;
let queue: Queue<StoredUserWebhookJob>;
let apiUrl: string;
let sinkUrl: string;
let initializedAfter: number;
let initializedBefore: number;
const requests: { method?: string; path?: string; headers: IncomingHttpHeaders; body: unknown }[] = [];
const statuses = new Map([['/retry', 429], ['/failure', 400]]);
const lifecycleFailure = vi.fn();

beforeAll(async () => {
	database = await createTestDatabase();
	database.config.outboundHttp.allowedPrivateNetworks = ['127.0.0.0/8'];
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('user-webhook-test', () => {}));
	seed = await seedRoleHttp(resources.dataSource);
	await resources.dataSource.getRepository(MiAccessToken).insert({
		id: seed.codec.newId(), userId: seed.actors.ordinary.id, token: 'scoped-webhook-token', hash: 'scoped-webhook-token', permission: ['read:account'],
	});
	const { redisForJobQueue: redis, processes } = database.config;
	queue = new Queue(USER_WEBHOOK_DELIVER, baseQueueOptions(redis, USER_WEBHOOK_DELIVER, processes.startupTimeoutMs));
	sink = createServer(async (req, res) => {
		const chunks: Buffer[] = [];
		for await (const chunk of req) {
			chunks.push(chunk);
		}
		requests.push({ method: req.method, path: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString()) });
		res.writeHead(statuses.get(req.url ?? '') ?? 204).end();
	});
	sink.listen(0, '127.0.0.1');
	await once(sink, 'listening');
	sinkUrl = `http://127.0.0.1:${(sink.address() as { port: number }).port}`;

	initializedAfter = Date.now();
	app = createBackendHttpApp(resources, database.config);
	initializedBefore = Date.now();
	server = await listenHttp(app, { port: 0 });
	apiUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	if (app) {
		await drainHttpAppWork(app);
	}
	await queue?.close();
	if (sink) {
		sink.close();
		await once(sink, 'close');
	}
	await resources?.close();
	await database?.close();
});

function call(input: object, token: string | null = seed.actors.ordinary.token, origin = apiUrl) {
	return fetch(`${origin}/api/i/webhooks/test`, {
		method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, i: token }),
	});
}

function packExpectedTime(key: string, value: unknown) {
	if (typeof value === 'string' && ['createdAt', 'updatedAt', 'lastFetchedAt'].includes(key)) {
		return Date.parse(value) - Date.parse(corpus.now);
	}
	return value;
}

function normalizeContent(job: StoredUserWebhookJob, earliest: number) {
	return JSON.parse(JSON.stringify(job.content, (key, value) => {
		if (key === 'createdAt') {
			expect(Date.parse(value)).toBeGreaterThanOrEqual(earliest);
			expect(Date.parse(value)).toBeLessThanOrEqual(job.createdAt);
			return 0;
		}
		if (key === 'updatedAt' || key === 'lastFetchedAt') {
			const days = Math.round((Date.parse(value) - initializedAfter) / 86400000);
			const offset = days * 86400000;
			expect(Date.parse(value) - offset).toBeGreaterThanOrEqual(initializedAfter);
			expect(Date.parse(value) - offset).toBeLessThanOrEqual(initializedBefore);
			return offset;
		}
		return value;
	}));
}

test('matches the fixed test endpoint and delivers exactly one attempt for each of seven jobs', async () => {
	const webhooks = resources.dataSource.getRepository(MiWebhook);
	const userId = seed.actors.ordinary.id;
	const fixtureUrl = (url: string) => url.replace('http://sink.invalid', sinkUrl);
	const idByCase = new Map(observations.cases.filter(item => item.job).map(item => [item.id, seed.codec.newId()]));
	await webhooks.insert([corpus.hook.id, ...idByCase.values()].map(id => ({
		...corpus.hook, id, userId, name: id, url: fixtureUrl(corpus.hook.url),
	})));
	const before = await webhooks.find({ order: { id: 'ASC' } });

	const earliest = Date.now();
	for (const item of corpus.cases) {
		const expected = observations.cases.find(observation => observation.id === item.id)!;
		const input = structuredClone(item.input);
		input.webhookId = idByCase.get(item.id) ?? input.webhookId;
		if (input.override?.url && typeof input.override.url === 'string') {
			input.override.url = fixtureUrl(input.override.url);
		}
		const response = await call(input, item.actor === 'bob' ? seed.actors.root.token : seed.actors.ordinary.token);
		expect(response.status, item.id).toBe(expected.status);
		if (expected.error) {
			expect((await response.json()).error, item.id).toEqual(expected.error);
		} else {
			expect(await response.text()).toBe('');
		}
	}

	await drainHttpAppWork(app);
	expect(await webhooks.find({ order: { id: 'ASC' } })).toEqual(before);
	const waiting = await queue.getWaiting();
	expect(waiting).toHaveLength(7);
	expect(new Set(waiting.map(job => job.data.eventId)).size).toBe(7);
	for (const [caseId, id] of idByCase) {
		const expected = observations.cases.find(item => item.id === caseId)!.job!;
		const job = waiting.find(candidate => candidate.name === id)!;
		expect(job.data).toEqual({
			...expected.data, webhookId: id, userId, to: fixtureUrl(expected.data.to), content: job.data.content,
			createdAt: expect.any(Number), eventId: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
		});
		expect(job.data.createdAt).toBeGreaterThanOrEqual(earliest);
		expect(job.data.createdAt).toBeLessThanOrEqual(Date.now());
		expect(job.opts).toMatchObject(expected.opts);
		expect(normalizeContent(job.data, earliest)).toEqual(JSON.parse(JSON.stringify(expected.data.content, packExpectedTime)));
	}

	const stop = await startQueueWorkers(resources, database.config, lifecycleFailure);
	try {
		await vi.waitFor(async () => {
			expect(await queue.getJobCounts('completed', 'failed', 'delayed', 'wait', 'active'))
				.toEqual({ completed: 5, failed: 2, delayed: 0, wait: 0, active: 0 });
		}, { timeout: 5000 });
	} finally {
		await stop();
	}
	expect(lifecycleFailure).not.toHaveBeenCalled();
	expect(requests).toHaveLength(7);
	const after = await webhooks.find({ order: { id: 'ASC' } });
	for (const [caseId, id] of idByCase) {
		const expected = observations.cases.find(item => item.id === caseId)!;
		const job = waiting.find(candidate => candidate.name === id)!;
		const finished = await queue.getJob(job.id!);
		expect(finished?.attemptsMade).toBe(1);
		expect(await finished?.getState()).toBe(expected.result === 'Success' ? 'completed' : 'failed');
		const request = requests.find(entry => entry.headers['x-misskey-hook-id'] === id)!;
		const { method, url, headers, body } = expected.delivery!;
		expect(request.method).toBe(method);
		expect(request.path).toBe(new URL(url).pathname);
		expect(request.headers).toMatchObject({
			...Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value])),
			'x-misskey-hook-id': id,
		});
		expect(request.body).toEqual({
			...body, hookId: id, userId, createdAt: job.data.createdAt, eventId: job.data.eventId, body: job.data.content,
		});
		const row = after.find(candidate => candidate.id === id)!;
		expect(row.latestStatus).toBe(expected.update!.latestStatus);
		expect(row.latestSentAt?.getTime()).toBeGreaterThanOrEqual(job.data.createdAt);
	}
	expect(after.map(row => ({ ...row, latestStatus: null, latestSentAt: null }))).toEqual(before);
	expect(after.find(row => row.id === corpus.hook.id)).toEqual(before.find(row => row.id === corpus.hook.id));
});

test('applies secure native authentication before validation and lookup', async () => {
	const before = await queue.count();
	for (const [token, status, code] of [
		[null, 400, 'ACCESS_DENIED'],
		['scoped-webhook-token', 400, 'ACCESS_DENIED'],
		[seed.actors.invalid.token, 401, 'AUTHENTICATION_FAILED'],
		[seed.actors.suspended.token, 403, 'YOUR_ACCOUNT_SUSPENDED'],
	] as const) {
		const response = await call({}, token);
		expect(response.status).toBe(status);
		expect((await response.json()).error.code).toBe(code);
	}
	await drainHttpAppWork(app);
	expect(await queue.count()).toBe(before);
});

test('counts requests against the source production rate window even when the hook is unknown', async () => {
	vi.stubEnv('NODE_ENV', 'production');
	const limited = createBackendHttpApp(resources, database.config);
	vi.unstubAllEnvs();
	const listener = await listenHttp(limited, { port: 0 });
	try {
		const origin = `http://127.0.0.1:${(listener.address() as { port: number }).port}`;
		const { max } = observations.access.limit;
		for (let i = 0; i < max; i++) {
			const result = await call({ webhookId: 'missing', type: 'reaction' }, seed.actors.root.token, origin);
			expect(result.status).toBe(400);
			expect((await result.json()).error.code).toBe('NO_SUCH_WEBHOOK');
		}
		const result = await call({ webhookId: 'missing', type: 'reaction' }, seed.actors.root.token, origin);
		expect(result.status).toBe(429);
		expect((await result.json()).error).toMatchObject({ code: 'RATE_LIMIT_EXCEEDED', id: 'd5826d14-3982-4d2e-8011-b9e9f02499ef' });
	} finally {
		await closeHttp(listener);
		await drainHttpAppWork(limited);
	}
});

test('responds before a failed enqueue and drains it without exposing request settings', async () => {
	const enqueue = vi.spyOn(resources, 'enqueueUserWebhookTest');
	const log = vi.spyOn(resources.logger, 'error');
	let reject!: (error: Error) => void;
	enqueue.mockImplementationOnce(() => new Promise((_, fail) => {
		reject = fail;
	}));
	const id = seed.codec.newId();
	await resources.dataSource.getRepository(MiWebhook).insert({
		id, userId: seed.actors.ordinary.id, name: 'enqueue failure', url: sinkUrl, on: [], secret: '',
	});
	try {
		const response = await call({ webhookId: id, type: 'note', override: { secret: 'transient-secret' } });
		expect(response.status).toBe(204);
		expect(log).not.toHaveBeenCalledWith('user-webhook.test-enqueue-failed', expect.anything());
		reject(new Error('fixture redis failure'));
		await drainHttpAppWork(app);
		expect(log).toHaveBeenCalledWith('user-webhook.test-enqueue-failed', { webhookId: id, type: 'note' });
	} finally {
		reject?.(new Error('fixture cleanup'));
		enqueue.mockRestore();
		log.mockRestore();
	}
});
