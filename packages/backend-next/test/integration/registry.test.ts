/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { MiAccessToken, MiApp, MiRegistryItem, MiUser, MiUserProfile } from 'backend-upstream/entities';
import { Redis } from 'ioredis';
import { WebSocket } from 'ws';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { openPostingWebSocket } from '../../src/composition/posting-websocket.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { assertMigrationsApplied } from '../../src/platform/database/check-migrations.js';
import { assertSchemaMatches } from '../../src/platform/database/check-schema.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp, registerHttpDrain } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { createTokenAuthenticator } from '../../src/platform/database/authenticate.js';
import corpus from '../../../../docs/superpowers/compatibility/registry/corpus.json' with { type: 'json' };
import source from '../../../../docs/superpowers/compatibility/registry/observations.json' with { type: 'json' };
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let server: Server, subscriber: Redis, socket: WebSocket;
let url: string;
const events: { userId: string; type: string; body: unknown }[] = [];
const messages: any[] = [];
const tokens: Record<string, string> = { alice: 'alicetoken123456', bob: 'bobtoken12345678' };
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('registry-test', () => {}));
	await resources.dataSource.getRepository(MiUser).insert(Object.entries(tokens).map(([id, token]) => ({ id, token, username: id, usernameLower: id })));
	await resources.dataSource.getRepository(MiUserProfile).insert({ userId: 'alice' });
	await resources.dataSource.getRepository(MiApp).insert({ id: 'legacyapp', name: 'registry app', description: 'registry test app', secret: 'not-a-production-secret', permission: ['read:account', 'write:account'], callbackUrl: null });
	await resources.dataSource.getRepository(MiAccessToken).insert([
		{ id: 'appone', userId: 'alice', appId: 'legacyapp', token: 'app-one-token', hash: 'app-one-hash', permission: [] },
		{ id: 'apptwo', userId: 'alice', token: 'app-two-token', hash: 'app-two-hash', permission: ['read:account', 'write:account'] },
		{ id: 'readonly', userId: 'alice', token: 'read-only-token', hash: 'read-only-hash', permission: ['read:account'] },
	]);
	subscriber = new Redis(database.config.redisForPubsub);
	subscriber.on('message', (_channel, text) => {
		const event = JSON.parse(text);
		if (event.channel?.startsWith('mainStream:') && event.message.type === 'registryUpdated') {
			events.push({ userId: event.channel.slice('mainStream:'.length), ...event.message });
		}
	});
	await subscriber.subscribe('example.test');
	server = await listenHttp(createBackendHttpApp(resources, database.config), { port: 0 });
	const streaming = await openPostingWebSocket(server, resources, database.config, () => {});
	registerHttpDrain(server, streaming.close);
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	socket = new WebSocket(`${url.replace('http:', 'ws:')}/streaming?i=${tokens.alice}`);
	socket.on('message', data => messages.push(JSON.parse(data.toString())));
	await new Promise<void>((resolve, reject) => {
		socket.once('open', resolve);
		socket.once('error', reject);
	});
	socket.send(JSON.stringify({ type: 'connect', body: { channel: 'main', id: 'registry-main' } }));
	// A successful round trip on the same Redis subscriber/socket confirms the main subscription is active.
	await vi.waitFor(async () => {
		await resources.postingStream.main('alice', 'registryReady', {});
		expect(messages.some(message => message.body?.type === 'registryReady')).toBe(true);
	});
});
afterAll(async () => {
	socket?.terminate();
	if (server) {
		await closeHttp(server);
	}
	subscriber?.disconnect();
	await resources?.close();
	await database?.close();
});

function request(operation: string, input: object = {}, token: string | null = tokens.alice) {
	return fetch(`${url}/api/i/registry/${operation}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, i: token }) });
}

function normalizedRows(rows: Array<{ userId: string; domain: string | null; scope: string[]; key: string; value: unknown }>) {
	return rows.map(({ userId, domain, scope, key, value }) => ({ userId, domain, scope, key, value })).sort((a, b) => JSON.stringify([a.userId, a.domain, a.scope, a.key]).localeCompare(JSON.stringify([b.userId, b.domain, b.scope, b.key])));
}

test('normal listening HTTP, PostgreSQL and Redis main events match all fixed source observations', async () => {
	for (const [index, step] of corpus.steps.entries()) {
		const expected = source.observations[index];
		if (step.fail) {
			await resources.dataSource.query('CREATE FUNCTION registry_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION \'injected registry failure\'; END; $$');
			await resources.dataSource.query(`CREATE TRIGGER registry_fail BEFORE ${step.fail.toUpperCase()} ON registry_item FOR EACH STATEMENT EXECUTE FUNCTION registry_fail()`);
		}
		let response: Response;
		try {
			response = await request(step.operation, step.input, step.tokenId ? step.tokenId === 'appone' ? 'app-one-token' : 'app-two-token' : tokens[step.userId]);
		} finally {
			if (step.fail) {
				await resources.dataSource.query('DROP TRIGGER registry_fail ON registry_item');
				await resources.dataSource.query('DROP FUNCTION registry_fail()');
			}
		}
		if (expected.error) {
			expect(response.status, step.id).toBe(step.fail ? 500 : 400);
			const error = (await response.json()).error;
			expect(error, step.id).toMatchObject(step.fail ? { code: 'INTERNAL_ERROR' } : expected.error);
		} else {
			expect(response.status, step.id).toBe(expected.status);
			if (response.status === 204) {
				expect(await response.text(), step.id).toBe('');
			} else {
				const value = await response.json();
				if (step.operation === 'get-detail') {
					const stored = await resources.dataSource.getRepository(MiRegistryItem).findOneByOrFail({ userId: step.userId, key: step.input.key });
					expect(value.updatedAt).toBe(stored.updatedAt.toISOString());
					value.updatedAt = '2026-12-03T00:00:00.000Z';
				}
				expect(value, step.id).toEqual(expected.value);
			}
		}
		const rows = await resources.dataSource.getRepository(MiRegistryItem).find();
		expect(normalizedRows(rows), step.id).toEqual(normalizedRows(expected.rows));
		await vi.waitFor(() => expect(events, step.id).toEqual(expected.events));
	}
	const aliceEvents = source.observations.at(-1)!.events.filter(event => event.userId === 'alice');
	await vi.waitFor(() => expect(messages.filter(message => message.body?.type === 'registryUpdated')).toEqual(aliceEvents.map(event => ({ type: 'channel', body: { id: 'registry-main', type: 'registryUpdated', body: event.body } }))));
});

test('real authentication preserves token identity for native, app, and standalone credentials', async () => {
	const authenticate = createTokenAuthenticator(resources.dataSource.manager, resources.logger);
	expect((await authenticate(tokens.alice))?.credential).toEqual({ userId: 'alice', native: true });
	for (const [token, tokenId] of [['app-one-token', 'appone'], ['APP-ONE-HASH', 'appone'], ['app-two-token', 'apptwo']]) {
		expect((await authenticate(token))?.credential).toEqual({ userId: 'alice', native: false, tokenId, permissions: new Set(['read:account', 'write:account']) });
	}
});

test('auth, permissions, suspension, secure listing, and invalid input cannot save or publish', async () => {
	const before = await resources.dataSource.getRepository(MiRegistryItem).find();
	const count = events.length;
	for (const [token, operation, code] of [
		[null, 'set', 'CREDENTIAL_REQUIRED'], ['invalid', 'set', 'AUTHENTICATION_FAILED'],
		['read-only-token', 'set', 'PERMISSION_DENIED'], ['app-one-token', 'scopes-with-domain', 'ACCESS_DENIED'],
	] as const) {
		expect((await (await request(operation, { key: 'denied', value: 1 }, token)).json()).error.code).toBe(code);
	}
	await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: true });
	try {
		expect((await (await request('set', {}, 'read-only-token')).json()).error.code).toBe('YOUR_ACCOUNT_SUSPENDED');
	} finally {
		await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false });
	}
	for (const operation of ['get-all', 'keys', 'keys-with-type']) {
		expect((await request(operation, { key: 123 })).status).toBe(200);
	}
	expect((await request('set', { key: 'x'.repeat(1025), value: 1 })).status).toBe(500);
	expect(await resources.dataSource.getRepository(MiRegistryItem).find()).toEqual(before);
	expect(events).toHaveLength(count);
});

test('copied registry entity matches migrated schema and cascades on owner deletion', async () => {
	await assertMigrationsApplied(database.config.database);
	await assertSchemaMatches(database.config.database);
	await expect(resources.dataSource.getRepository(MiRegistryItem).insert({ id: 'orphan', userId: 'unknown', updatedAt: new Date(), key: 'key', scope: [], domain: null, value: {} })).rejects.toThrow();
	await resources.dataSource.getRepository(MiUser).delete('bob');
	expect(await resources.dataSource.getRepository(MiRegistryItem).countBy({ userId: 'bob' })).toBe(0);
});

test('publication rejection preserves the committed write and is diagnosed', async () => {
	const original = resources.postingStream.main;
	const error = vi.spyOn(resources.logger, 'error');
	resources.postingStream.main = async () => {
		throw Error('pubsub unavailable');
	};
	try {
		expect((await request('set', { key: 'pubsub-failure', value: 42 })).status).toBe(204);
		expect(await resources.dataSource.getRepository(MiRegistryItem).findOneByOrFail({ userId: 'alice', key: 'pubsub-failure' })).toMatchObject({ value: 42 });
		await vi.waitFor(() => expect(error).toHaveBeenCalledWith('registry.publish-failed', expect.anything()));
		error.mockImplementation(() => {
			throw Error('diagnostic unavailable');
		});
		expect((await request('set', { key: 'diagnostic-failure', value: 43 })).status).toBe(204);
		expect(await resources.dataSource.getRepository(MiRegistryItem).findOneByOrFail({ userId: 'alice', key: 'diagnostic-failure' })).toMatchObject({ value: 43 });
	} finally {
		resources.postingStream.main = original;
		error.mockRestore();
	}
});

test('scope and key listings avoid selecting stored JSON values', async () => {
	await resources.dataSource.getRepository(MiRegistryItem).insert({ id: 'projection', userId: 'alice', updatedAt: new Date(), key: 'large', scope: ['projection'], domain: null, value: { payload: 'x'.repeat(65536) } as MiRegistryItem['value'] });
	const queries: string[] = [];
	const log = vi.spyOn(resources.dataSource.logger, 'logQuery').mockImplementation(query => {
		queries.push(query);
	});
	try {
		for (const operation of ['scopes-with-domain', 'keys']) {
			queries.length = 0;
			const response = await request(operation, { scope: ['projection'] });
			expect(response.status).toBe(200);
			const reads = queries.filter(query => query.startsWith('SELECT ') && query.includes('FROM "registry_item"'));
			expect(reads).toHaveLength(1);
			const selected = reads[0].split(' FROM ')[0];
			expect(selected).not.toContain('"value"');
			expect(selected).not.toContain('"updatedAt"');
			if (operation === 'keys') {
				expect(await response.json()).toEqual(['large']);
				expect(selected).not.toContain('"scope"');
				expect(selected).not.toContain('"domain"');
			} else {
				expect(await response.json()).toContainEqual({ domain: null, scopes: expect.arrayContaining([['projection']]) });
				expect(selected).not.toContain('"key"');
			}
		}
	} finally {
		log.mockRestore();
	}
});
