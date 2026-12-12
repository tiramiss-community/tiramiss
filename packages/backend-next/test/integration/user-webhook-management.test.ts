/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Redis } from 'ioredis';
import { MiAccessToken, MiMeta, MiRole, MiRoleAssignment, MiUser, MiWebhook } from 'backend-upstream/entities';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import corpus from '../../../../docs/superpowers/compatibility/user-webhook/management/corpus.json' with { type: 'json' };
import observations from '../../../../docs/superpowers/compatibility/user-webhook/management/observations.json' with { type: 'json' };
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let subscriber: Redis;
let url: string;
const tokens = { alice: 'alicewebhook0000', bob: 'bobwebhook000000', carol: 'carolwebhook0000' };
const settings = { name: 'limit test', url: 'https://hook.example.test', on: ['note'] };
const messages: { type: string; body: { id: string } }[] = [];

beforeAll(async () => {
	database = await createTestDatabase();
	database.config.url = 'http://user-webhook-management.test';
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('webhook-management-test', () => {}));
	await resources.dataSource.getRepository(MiUser).insert(Object.entries(tokens).map(([id, token]) => ({ id, token, username: id, usernameLower: id })));
	await resources.dataSource.getRepository(MiMeta).insert({ id: 'singleton' });
	await resources.dataSource.getRepository(MiAccessToken).insert([
		{ id: 'read', userId: 'alice', token: 'webhookreadaccesstoken', hash: 'webhookreadaccesstoken', permission: ['read:account'] },
		{ id: 'write', userId: 'alice', token: 'webhookwriteaccesstoken', hash: 'webhookwriteaccesstoken', permission: ['write:account'] },
	]);
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	subscriber = new Redis(database.config.redisForPubsub);
	subscriber.on('message', (_topic, payload) => {
		const envelope = JSON.parse(payload);
		if (envelope.channel === 'internal') {
			messages.push(envelope.message);
		}
	});
	await subscriber.subscribe(new URL(database.config.url).host);
});

afterAll(async () => {
	subscriber?.disconnect();
	if (server) {
		await closeHttp(server);
		await drainHttpAppWork(app);
	}
	await resources?.close();
	await database?.close();
});

function request(operation: string, input: object = {}, token: string | null = tokens.alice) {
	return fetch(`${url}/api/i/webhooks/${operation}`, {
		method: 'POST', headers: { 'Content-Type': 'application/json', ...(token === null ? {} : { Authorization: `Bearer ${token}` }) },
		body: JSON.stringify(input),
	});
}

async function observePublications(id: string) {
	await drainHttpAppWork(app);
	// The production publisher gives the observation socket a FIFO boundary for earlier messages.
	await resources.publishInternalEvent('comparisonBarrier', { id });
	await vi.waitFor(() => expect(messages).toContainEqual({ type: 'comparisonBarrier', body: { id } }));
	return messages.splice(0).filter(message => message.type.startsWith('webhook'));
}

async function resetRows() {
	const repository = resources.dataSource.getRepository(MiWebhook);
	await repository.clear();
	await repository.insert(corpus.rows.map(row => ({ ...row, on: row.on as MiWebhook['on'], latestSentAt: row.latestSentAt ? new Date(row.latestSentAt) : null })));
	return repository;
}

for (const expected of observations.cases) {
	const item = corpus.cases.find(candidate => candidate.id === expected.id)!;
	test(`normal HTTP, PostgreSQL and Redis match fixed source: ${item.id}`, async () => {
		const repository = await resetRows();
		await resources.dataSource.getRepository(MiMeta).update('singleton', { policies: { webhookLimit: item.limit ?? 3 } as never });
		const input = Object.fromEntries(Object.entries(item.input).map(([key, value]) => [key, typeof value === 'object' && value && 'repeat' in value ? 'x'.repeat(value.repeat) : value]));
		const response = await request(item.operation, input, tokens[(item.actor ?? 'alice') as keyof typeof tokens]);
		const result = response.status === 204 ? undefined : await response.json();
		expect(response.status, JSON.stringify(result)).toBe(expected.status);
		const generatedId = item.operation === 'create' && response.ok ? result.id : undefined;
		if (generatedId) {
			expect(generatedId).toMatch(/^[a-zA-Z0-9]+$/);
		}
		const normalize = (value: unknown) => JSON.parse(JSON.stringify(value, (_key, field) => generatedId && field === generatedId ? corpus.newId : field));
		if (expected.error) {
			if (expected.status === 500) {
				expect(result.error).toMatchObject({ code: expected.error.code, info: { e: { code: expected.error.type } } });
			} else {
				expect(result.error).toEqual(expected.error);
			}
		} else if (expected.status === 204) {
			expect(await response.text()).toBe('');
		} else {
			expect(normalize(result)).toEqual(expected.result);
		}
		const events = await observePublications(item.id);
		expect(normalize(events)).toEqual(expected.events);
		expect(normalize(await repository.find()).sort((a: MiWebhook, b: MiWebhook) => a.id.localeCompare(b.id))).toEqual(expected.rows);
	});
}

test('credentials, scopes and suspension are checked before input and ownership', async () => {
	for (const operation of ['create', 'update', 'delete', 'show', 'list']) {
		const writer = ['create', 'update', 'delete'].includes(operation);
		const deniedToken = writer ? 'webhookreadaccesstoken' : 'webhookwriteaccesstoken';
		const missing = await request(operation, {}, null);
		expect(missing.status).toBe(401);
		expect((await missing.json()).error.code).toBe('CREDENTIAL_REQUIRED');
		const denied = await request(operation, {}, deniedToken);
		expect(denied.status).toBe(403);
		expect((await denied.json()).error.code).toBe('PERMISSION_DENIED');
	}
	const users = resources.dataSource.getRepository(MiUser);
	await users.update('alice', { isSuspended: true, movedToUri: 'https://moved.example.test' });
	try {
		const denied = await request('create', {}, 'webhookreadaccesstoken');
		expect(denied.status).toBe(403);
		expect((await denied.json()).error.code).toBe('YOUR_ACCOUNT_SUSPENDED');
		await users.update('alice', { isSuspended: false });
		expect((await request('list', {}, 'webhookreadaccesstoken')).status).toBe(200);
		expect((await request('create', settings, 'webhookwriteaccesstoken')).status).toBe(200);
	} finally {
		await users.update('alice', { isSuspended: false, movedToUri: null });
		await observePublications('scopes');
	}
});

test('the effective role policy counts inactive settings and can raise the instance limit', async () => {
	const repository = await resetRows();
	const roles = resources.dataSource.getRepository(MiRole);
	const assignments = resources.dataSource.getRepository(MiRoleAssignment);
	const meta = resources.dataSource.getRepository(MiMeta);
	await meta.update('singleton', { policies: { webhookLimit: 1 } as never });
	try {
		await roles.insert({ id: 'webhookcreator', name: 'Webhook creator', description: '', updatedAt: new Date(), lastUsedAt: new Date(), policies: { webhookLimit: { useDefault: false, priority: 1, value: 2 } } as never });
		await assignments.insert({ id: 'creatorassignment', userId: 'alice', roleId: 'webhookcreator' });
		expect((await request('create', settings)).status).toBe(200);
		const rejected = await request('create', settings);
		expect(rejected.status).toBe(400);
		expect((await rejected.json()).error.code).toBe('TOO_MANY_WEBHOOKS');
		expect(await repository.countBy({ userId: 'alice' })).toBe(2);
		expect(await observePublications('effectivePolicy')).toHaveLength(1);
	} finally {
		await assignments.delete('creatorassignment');
		await roles.delete('webhookcreator');
		await meta.update('singleton', { policies: {} });
	}
});

test('rejected INSERT, UPDATE and DELETE keep the rows and publish no settings events', async () => {
	const repository = await resetRows();
	const before = await repository.find({ order: { id: 'ASC' } });
	await resources.dataSource.getRepository(MiMeta).update('singleton', { policies: {} });
	await resources.dataSource.query(`CREATE FUNCTION reject_webhook_change() RETURNS trigger AS $$
		BEGIN RAISE EXCEPTION 'webhook fixture rejected'; END;
	$$ LANGUAGE plpgsql`);
	await resources.dataSource.query('CREATE TRIGGER reject_webhook_change BEFORE INSERT OR UPDATE OR DELETE ON webhook FOR EACH ROW EXECUTE FUNCTION reject_webhook_change()');
	try {
		for (const [operation, input] of [
			['create', settings],
			['update', { webhookId: 'alicehook', active: true }],
			['delete', { webhookId: 'alicehook' }],
		] as const) {
			const failure = await request(operation, input);
			expect(failure.status).toBe(500);
			expect((await failure.json()).error.code).toBe('INTERNAL_ERROR');
		}
		expect(await observePublications('failedWrites')).toEqual([]);
		expect(await repository.find({ order: { id: 'ASC' } })).toEqual(before);
	} finally {
		await resources.dataSource.query('DROP TRIGGER reject_webhook_change ON webhook');
		await resources.dataSource.query('DROP FUNCTION reject_webhook_change()');
	}
});

test('concurrent creates serialize the last slot for one owner without blocking another owner', async () => {
	const repository = await resetRows();
	await resources.dataSource.getRepository(MiMeta).update('singleton', { policies: { webhookLimit: 2 } as never });
	const runner = resources.dataSource.createQueryRunner();
	await runner.connect();
	await runner.startTransaction();
	const pending: Promise<Response>[] = [];
	try {
		await runner.query('SELECT id FROM "user" WHERE id = $1 FOR NO KEY UPDATE', ['alice']);
		pending.push(request('create', { ...settings, name: 'first' }), request('create', { ...settings, name: 'second' }));
		await vi.waitFor(async () => {
			const [waiting] = await resources.dataSource.query(`SELECT count(*) AS count FROM pg_stat_activity
				WHERE datname = current_database() AND wait_event_type = 'Lock'
				AND query LIKE '%FOR NO KEY UPDATE%'`);
			expect(waiting.count).toBe(2);
		});
		expect(await repository.countBy({ userId: 'alice' })).toBe(1);
		expect((await request('create', settings, tokens.bob)).status).toBe(200);
		await runner.rollbackTransaction();

		const responses = await Promise.all(pending);
		expect(responses.map(response => response.status).sort()).toEqual([200, 400]);
		const winner = await responses.find(response => response.ok)!.json();
		const denied = await responses.find(response => !response.ok)!.json();
		expect(denied.error.code).toBe('TOO_MANY_WEBHOOKS');
		expect(await repository.countBy({ userId: 'alice' })).toBe(2);
		const events = await observePublications('serializedCreate');
		expect(events.filter(event => 'userId' in event.body && event.body.userId === 'alice')).toEqual([{ type: 'webhookCreated', body: winner }]);
	} finally {
		if (runner.isTransactionActive) {
			await runner.rollbackTransaction();
		}
		await Promise.allSettled(pending);
		await runner.release();
	}
});

test('rejected COMMIT rolls back creation before publishing a settings event', async () => {
	const repository = await resetRows();
	await resources.dataSource.getRepository(MiMeta).update('singleton', { policies: {} });
	await resources.dataSource.query(`CREATE FUNCTION reject_webhook_commit() RETURNS trigger AS $$
		BEGIN RAISE EXCEPTION 'webhook fixture rejected at commit'; END;
	$$ LANGUAGE plpgsql`);
	await resources.dataSource.query(`CREATE CONSTRAINT TRIGGER reject_webhook_commit AFTER INSERT ON webhook
		DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_webhook_commit()`);
	try {
		const response = await request('create', settings);
		expect(response.status).toBe(500);
		expect((await response.json()).error.code).toBe('INTERNAL_ERROR');
		expect(await repository.countBy({ userId: 'alice' })).toBe(1);
		expect(await observePublications('failedCommit')).toEqual([]);
	} finally {
		await resources.dataSource.query('DROP TRIGGER reject_webhook_commit ON webhook');
		await resources.dataSource.query('DROP FUNCTION reject_webhook_commit()');
	}
});
