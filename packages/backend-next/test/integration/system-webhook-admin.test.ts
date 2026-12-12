/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { MiAccessToken, MiModerationLog, MiSystemWebhook } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createSystemWebhookStore } from '../../src/platform/database/system-webhooks.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { openInternalEvents } from '../../src/platform/internal-events.js';
import { createLogger } from '../../src/platform/logger.js';
import { createSystemWebhookCache } from '../../src/platform/system-webhook-cache.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import { createSystemWebhookSource } from '../helpers/system-webhook-source.js';
import type { Server } from 'node:http';
import type { InternalEvent } from '../../src/platform/internal-events.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let seed: Awaited<ReturnType<typeof seedRoleHttp>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let url: string;
let events: Awaited<ReturnType<typeof openInternalEvents>>;
let peer: ReturnType<typeof createSystemWebhookCache<MiSystemWebhook>>;
let peerTime = 0;
const received: InternalEvent[] = [];
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
const settings = { isActive: true, name: 'alerts', on: ['userCreated', 'abuseReport'], url: 'not-a-url' };

beforeAll(async () => {
	database = await createTestDatabase();
	database.config.redisForPubsub = { ...database.config.redis, port: Number(process.env.BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT ?? 56380) };
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('system-webhook-admin-test', () => {}));
	seed = await seedRoleHttp(resources.dataSource);
	await resources.dataSource.getRepository(MiAccessToken).insert({
		id: seed.codec.newId(), userId: seed.actors.moderator.id, token: 'system-webhook-token',
		hash: 'system-webhook-token', permission: ['write:admin:system-webhook'],
	});
	events = await openInternalEvents({ subscriberConfig: database.config.redisForPubsub, url: database.config.url, onError: error => {
		throw error;
	} });
	events.register({ onInternal(event) {
		if (event.type.startsWith('systemWebhook')) {
			received.push(event);
		}
	} });
	peer = createSystemWebhookCache({ events, readActive: createSystemWebhookStore(resources.dataSource).readActive, clock: () => peerTime });
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	if (app) {
		await drainHttpAppWork(app);
	}
	await peer?.close();
	await events?.close();
	await resources?.close();
	await database?.close();
});

beforeEach(async () => {
	await drainHttpAppWork(app);
	await resources.dataSource.getRepository(MiSystemWebhook).deleteAll();
	await resources.dataSource.getRepository(MiModerationLog).clear();
	peerTime = 0;
	peer.invalidate();
	resources.systemWebhooks.invalidate();
	received.length = 0;
});

function call(operation: string, input: object = {}, token: string | null = seed.actors.moderator.token) {
	return fetch(`${url}/api/admin/system-webhook/${operation}`, {
		method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, i: token }),
	});
}

test('listening CRUD matches fixed endpoint callbacks, packer, storage and effect payloads', async () => {
	expect(await peer.readActive()).toEqual([]);
	const createdResponse = await call('create', settings);
	expect(createdResponse.status).toBe(200);
	const created = await createdResponse.json();
	expect(created).toEqual({
		id: expect.any(String), ...settings, updatedAt: expect.any(String),
		latestSentAt: null, latestStatus: null, secret: '',
	});
	await vi.waitFor(async () => {
		expect(json(await peer.readActive())).toEqual([created]);
	});
	const updatedInput = { ...settings, id: created.id, on: ['abuseReportResolved', 'abuseReportResolved'], secret: 'fixture-secret' };
	const updatedResponse = await call('update', updatedInput);
	expect(updatedResponse.status).toBe(200);
	const updated = await updatedResponse.json();
	expect(await (await call('show', { id: created.id })).json()).toEqual(updated);
	expect(await (await call('list', { on: ['userCreated'] })).json()).toEqual([]);
	expect(await (await call('list', { on: ['abuseReportResolved', 'userCreated'] })).json()).toEqual([]);
	expect(await (await call('list', { isActive: true, on: ['abuseReportResolved'] })).json()).toEqual([updated]);
	await vi.waitFor(async () => expect(json(await peer.readActive())).toEqual([updated]));

	const disabledInput = { ...updatedInput, isActive: false, secret: undefined };
	const disabled = await (await call('update', disabledInput)).json();
	expect(disabled).toMatchObject({ isActive: false, secret: '' });
	expect(await (await call('list', { isActive: false, on: [] })).json()).toEqual([disabled]);
	await vi.waitFor(async () => expect(await peer.readActive()).toEqual([]));

	const enabledInput = { ...updatedInput, isActive: true };
	const enabled = await (await call('update', enabledInput)).json();
	await vi.waitFor(async () => expect(json(await peer.readActive())).toEqual([enabled]));
	expect((await call('delete', { id: created.id })).status).toBe(204);
	await vi.waitFor(async () => expect(await peer.readActive()).toEqual([]));
	await drainHttpAppWork(app);
	await vi.waitFor(() => expect(received).toHaveLength(5));
	expect(await resources.dataSource.getRepository(MiSystemWebhook).count()).toBe(0);
	const actualLogs = (await resources.dataSource.getRepository(MiModerationLog).find({ order: { id: 'ASC' } }))
		.map(row => ({ actorId: row.userId, type: row.type, info: row.info }));

	// Use the same PostgreSQL schema for the literal source methods after the HTTP trace.
	const source = createSystemWebhookSource(resources.dataSource.manager, created.id, updated.updatedAt);
	const actorId = seed.actors.moderator.id;
	const sourceCreated = await source.call('create', { ...settings, secret: '' }, actorId) as typeof created;
	expect(new Date(sourceCreated.updatedAt).toISOString()).toBe(sourceCreated.updatedAt);
	expect({ ...sourceCreated, updatedAt: created.updatedAt }).toEqual(created);
	const sourceUpdated = await source.call('update', updatedInput, actorId);
	expect(sourceUpdated).toEqual(updated);
	expect(await source.call('show', { id: created.id }, actorId)).toEqual(updated);
	expect(await source.call('list', { isActive: true, on: ['abuseReportResolved'] }, actorId)).toEqual([updated]);
	source.setUpdatedAt(disabled.updatedAt);
	const sourceDisabled = await source.call('update', disabledInput, actorId);
	expect(sourceDisabled).toEqual(disabled);
	source.setUpdatedAt(enabled.updatedAt);
	expect(await source.call('update', enabledInput, actorId)).toEqual(enabled);
	await source.call('delete', { id: created.id }, actorId);
	const sourceEvents = json(source.events);
	sourceEvents[0].body.updatedAt = created.updatedAt;
	expect(sourceEvents).toEqual(received);
	const sourceLogs = json(source.logs);
	sourceLogs[0].info.webhook.updatedAt = created.updatedAt;
	sourceLogs[1].info.before.updatedAt = created.updatedAt;
	expect(sourceLogs).toEqual(actualLogs);
});

test.each([
	['root', 200, undefined], ['administrator', 200, undefined], ['moderator', 200, undefined],
	['ordinary', 403, 'ROLE_PERMISSION_DENIED'], ['expired', 403, 'ROLE_PERMISSION_DENIED'],
	['suspended', 403, 'YOUR_ACCOUNT_SUSPENDED'], ['invalid', 401, 'AUTHENTICATION_FAILED'],
])('native gate for %s', async (actor, status, code) => {
	const response = await call('list', {}, seed.actors[actor].token);
	expect(response.status).toBe(status);
	if (code) {
		expect((await response.json()).error.code).toBe(code);
	}
});

test('secure gate refusal, unsupported method, validation and missing ID error boundaries', async () => {
	for (const token of [null, 'system-webhook-token', seed.actors.appRead.token]) {
		const response = await call('show', { id: 'none' }, token);
		expect(response.status).toBe(400);
		expect((await response.json()).error.code).toBe('ACCESS_DENIED');
	}
	expect((await fetch(`${url}/api/admin/system-webhook/list`)).status).toBe(405);
	for (const [operation, input] of [
		['create', { ...settings, on: ['unknown'] }],
		['create', { ...settings, name: 'x'.repeat(256) }],
		['create', { ...settings, url: '' }],
		['update', { id: 'absent' }],
		['delete', { id: 'bad-id' }],
	] as const) {
		const response = await call(operation, input);
		expect(response.status).toBe(400);
		expect((await response.json()).error.code).toBe('INVALID_PARAM');
	}
	const show = await call('show', { id: 'absent' });
	expect(show.status).toBe(404);
	expect((await show.json()).error).toMatchObject({ code: 'NO_SUCH_SYSTEM_WEBHOOK', kind: 'server', id: '38dd1ffe-04b4-6ff5-d8ba-4e6a6ae22c9d' });
	for (const [operation, input] of [['update', { ...settings, id: 'absent' }], ['delete', { id: 'absent' }]] as const) {
		const response = await call(operation, input);
		expect(response.status).toBe(500);
		expect((await response.json()).error).toMatchObject({ code: 'INTERNAL_ERROR', info: { e: { code: 'EntityNotFoundError' } } });
		await expect(createSystemWebhookSource(resources.dataSource.manager, 'absent', new Date().toISOString())
			.call(operation, input, seed.actors.moderator.id)).rejects.toThrow('Could not find any entity');
	}
	await drainHttpAppWork(app);
	expect(received).toEqual([]);
	expect(await resources.dataSource.getRepository(MiModerationLog).count()).toBe(0);
});

test('publisher failure preserves settings and audit, and a peer refreshes after the missed notification', async () => {
	expect(await resources.systemWebhooks.readActive()).toEqual([]);
	expect(await peer.readActive()).toEqual([]);
	const publisher = vi.spyOn(resources, 'publishInternalEvent');
	let release!: () => void;
	const blocked = new Promise<void>(resolve => {
		release = resolve;
	});
	let readCommitted!: (found: boolean) => void;
	const committed = new Promise<boolean>(resolve => {
		readCommitted = resolve;
	});
	publisher.mockImplementationOnce(async (_type, body) => {
		const { id } = body as MiSystemWebhook;
		const row = await resources.dataSource.getRepository(MiSystemWebhook).findOneBy({ id });
		readCommitted(row !== null);
		await blocked;
		throw new Error('publisher unavailable');
	});
	try {
		const response = await call('create', settings);
		expect(response.status).toBe(200);
		const row = await response.json();
		expect(await committed).toBe(true);
		expect(json(await resources.systemWebhooks.readActive())).toEqual([row]);
		await vi.waitFor(async () => {
			expect(await resources.dataSource.getRepository(MiModerationLog).countBy({ type: 'createSystemWebhook' })).toBe(1);
		});
		release();
		await drainHttpAppWork(app);
		expect(await (await call('show', { id: row.id })).json()).toEqual(row);
		peerTime = 29_999;
		expect(await peer.readActive()).toEqual([]);
		peerTime = 30_000;
		expect(json(await peer.readActive())).toEqual([row]);
	} finally {
		release();
		publisher.mockRestore();
	}
});

test('HTTP and notification complete while an audit insert waits and subsequently fails in PostgreSQL', async () => {
	const lock = resources.dataSource.createQueryRunner();
	const log = vi.spyOn(resources.logger, 'error');
	await lock.connect();
	await lock.startTransaction();
	await lock.query('ALTER TABLE moderation_log ADD CONSTRAINT system_webhook_audit_test CHECK (type <> \'createSystemWebhook\')');
	let response: Response | undefined;
	const operation = call('create', settings).then(result => {
		response = result;
		return result;
	});
	try {
		await vi.waitFor(() => expect(response?.status).toBe(200));
		const saved = await (await operation).json();
		await vi.waitFor(async () => {
			expect(json(await peer.readActive())).toEqual([saved]);
			const waiting = await resources.dataSource.query('SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = \'Lock\' AND query LIKE \'%INSERT INTO%moderation_log%\'');
			expect(waiting.length).toBeGreaterThan(0);
		});
		await lock.commitTransaction();
		await drainHttpAppWork(app);
		expect(await resources.dataSource.getRepository(MiModerationLog).count()).toBe(0);
		expect(log).toHaveBeenCalledWith('system-webhook.effect-failed', { effect: 'createSystemWebhook' });
		expect(await (await call('show', { id: saved.id })).json()).toEqual(saved);
	} finally {
		if (lock.isTransactionActive) {
			await lock.rollbackTransaction();
		}
		await lock.release();
		await operation;
		await drainHttpAppWork(app);
		await resources.dataSource.query('ALTER TABLE moderation_log DROP CONSTRAINT IF EXISTS system_webhook_audit_test');
		log.mockRestore();
	}
});

test('a failed settings update rolls back and starts neither a notification nor an audit', async () => {
	const created = await (await call('create', settings)).json();
	await drainHttpAppWork(app);
	await vi.waitFor(() => expect(received.map(event => event.type)).toEqual(['systemWebhookCreated']));
	await resources.dataSource.query('ALTER TABLE system_webhook ADD CONSTRAINT system_webhook_write_test CHECK (name <> \'rejected\')');
	try {
		const response = await call('update', { ...settings, id: created.id, name: 'rejected' });
		expect(response.status).toBe(500);
		await drainHttpAppWork(app);
		expect(await (await call('show', { id: created.id })).json()).toEqual(created);
		expect(received.map(event => event.type)).toEqual(['systemWebhookCreated']);
		expect(await resources.dataSource.getRepository(MiModerationLog).countBy({ type: 'updateSystemWebhook' })).toBe(0);
	} finally {
		await resources.dataSource.query('ALTER TABLE system_webhook DROP CONSTRAINT system_webhook_write_test');
	}
});

test('competing HTTP updates lock the row before capturing the audit predecessor and updatedAt', async () => {
	const created = await (await call('create', settings)).json();
	const lock = resources.dataSource.createQueryRunner();
	const updates: Promise<Response>[] = [];
	let completed = 0;
	let releasedAt: number;
	let outcomes: Response[];
	await lock.connect();
	try {
		await lock.startTransaction();
		await lock.manager.getRepository(MiSystemWebhook).findOneOrFail({ where: { id: created.id }, lock: { mode: 'pessimistic_write' } });
		for (const name of ['first HTTP update', 'second HTTP update']) {
			updates.push(call('update', { ...settings, id: created.id, name }).then(response => {
				completed++;
				return response;
			}));
			await vi.waitFor(async () => {
				const waiting = await resources.dataSource.query(
					'SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = \'Lock\' AND query LIKE \'%system_webhook%FOR UPDATE%\'',
				);
				expect(waiting).toHaveLength(updates.length);
			});
			expect(completed).toBe(0);
		}
		releasedAt = Date.now();
		await lock.commitTransaction();
	} finally {
		if (lock.isTransactionActive) {
			await lock.rollbackTransaction();
		}
		await lock.release();
		outcomes = await Promise.all(updates);
		await drainHttpAppWork(app);
	}
	expect(outcomes.map(response => response.status)).toEqual([200, 200]);
	const responses = await Promise.all(outcomes.map(response => response.json()));
	for (const response of responses) {
		expect(Date.parse(response.updatedAt)).toBeGreaterThanOrEqual(releasedAt);
	}
	const entries = await resources.dataSource.getRepository(MiModerationLog).findBy({ type: 'updateSystemWebhook' });
	expect(entries).toHaveLength(2);
	const snapshots = entries.map(entry => entry.info as { before: typeof created; after: typeof created });
	const first = snapshots.find(entry => entry.before.name === created.name);
	const second = snapshots.find(entry => entry.before.name !== created.name);
	expect(first?.before).toEqual(created);
	expect(second?.before).toEqual(first?.after);
	expect(responses).toEqual(expect.arrayContaining([first?.after, second?.after]));
	expect(await (await call('show', { id: created.id })).json()).toEqual(second?.after);
});
