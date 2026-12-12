/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { once } from 'node:events';
import { MiAccessToken, MiDriveFile, MiEmoji, MiModerationLog, MiRoleAssignment } from 'backend-upstream/entities';
import { WebSocket } from 'ws';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { openPostingWebSocket } from '../../src/composition/posting-websocket.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp, registerHttpDrain } from '../../src/processes/http.js';
import { createEmojiMutationSource } from '../helpers/admin-emoji-mutation-source.js';
import { createTestDatabase } from '../helpers/database.js';
import { seedRoleHttp } from '../helpers/role-http.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let reference: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let sourceDb: ReturnType<typeof createDataSource>;
let source: ReturnType<typeof createEmojiMutationSource>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Awaited<ReturnType<typeof listenHttp>>;
let ws: WebSocket;
let url: string;
let seed: Awaited<ReturnType<typeof seedRoleHttp>>;
let addedId: string;
let fence = 0;
const messages: { type: string; body: unknown }[] = [];
const initialRows = [
	{ id: 'local1', name: 'existing', host: null, publicUrl: '', originalUrl: 'https://img.test/existing', aliases: ['before'], category: 'saved', license: 'CC0', type: 'image/png', isSensitive: true, localOnly: true, roleIdsThatCanBeUsedThisEmojiAsReaction: ['role1'] },
	{ id: 'local2', name: 'second', host: null, originalUrl: 'https://img.test/second' },
	{ id: 'remote1', name: 'remote', host: 'remote.test', originalUrl: 'https://remote.test/emoji', uri: 'https://remote.test/object' },
];

beforeAll(async () => {
	database = await createTestDatabase();
	reference = await createTestDatabase();
	database.config.redisForPubsub = { ...database.config.redisForPubsub, port: Number(process.env.BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT ?? 56380) };
	await Promise.all([migrateDatabase(database.config.database), migrateDatabase(reference.config.database)]);
	sourceDb = await createDataSource(reference.config.database).initialize();
	resources = await connectResources(database.config, createLogger('admin-emoji-mutations', () => {}));
	seed = await seedRoleHttp(resources.dataSource);
	await resources.dataSource.query('UPDATE role SET policies = $1 WHERE id = $2', [
		JSON.stringify({ canManageCustomEmojis: { priority: 1, useDefault: false, value: true } }), seed.roleId,
	]);
	await resources.dataSource.getRepository(MiRoleAssignment).insert({ id: seed.codec.newId(), roleId: seed.roleId, userId: seed.actors.ordinary.id });
	await resources.dataSource.getRepository(MiAccessToken).insert({
		id: seed.codec.newId(), userId: seed.actors.ordinary.id, token: 'emoji-write-permitted-token', hash: 'emoji-write-permitted-token', permission: ['write:admin:emoji'],
	});
	for (const db of [resources.dataSource, sourceDb]) {
		await db.getRepository(MiDriveFile).insert([
			{ id: 'png', name: 'png', md5: '0'.repeat(32), size: 1, storedInternal: false, type: 'image/png', url: 'https://img.test/original', webpublicUrl: 'https://img.test/resized', webpublicType: 'image/webp' },
			{ id: 'gif', name: 'gif', md5: '0'.repeat(32), size: 1, storedInternal: false, type: 'image/gif', url: 'https://img.test/gif' },
			{ id: 'text', name: 'text', md5: '0'.repeat(32), size: 1, storedInternal: false, type: 'text/plain', url: 'https://img.test/text' },
		]);
	}

	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	const streaming = await openPostingWebSocket(server, resources, database.config, error => {
		throw error;
	});
	registerHttpDrain(server, streaming.close);
	ws = new WebSocket(`${url.replace('http:', 'ws:')}/streaming`);
	ws.on('message', data => messages.push(JSON.parse(data.toString())));
	await once(ws, 'open');
});

beforeEach(async () => {
	for (const db of [resources.dataSource, sourceDb]) {
		await db.getRepository(MiEmoji).clear();
		await db.getRepository(MiEmoji).insert(initialRows);
	}
	await resources.dataSource.getRepository(MiModerationLog).clear();
	await resources.actorEmojis.refreshLocal();
	messages.length = 0;
	source = createEmojiMutationSource(sourceDb.manager, () => addedId);
});

afterAll(async () => {
	ws?.terminate();
	if (server) {
		await closeHttp(server);
	}
	if (app) {
		await drainHttpAppWork(app);
	}
	await resources?.close();
	await sourceDb?.destroy();
	await database?.close();
	await reference?.close();
});

type Operation = Parameters<ReturnType<typeof createEmojiMutationSource>['run']>[0];
type SourceActor = Parameters<ReturnType<typeof createEmojiMutationSource>['run']>[2];

function normalize(value: unknown) {
	return JSON.parse(JSON.stringify(value, (key, entry) => key === 'updatedAt' && typeof entry === 'string' ? '<instant>' : entry));
}

async function compare(operation: Operation, input: object, actor: SourceActor = { id: seed.actors.root.id, root: true }, token: string | null = seed.actors.root.token) {
	const response = await fetch(`${url}/api/admin/emoji/${operation}`, {
		method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, i: token }),
	});
	const body = response.status === 204 ? undefined : await response.json();
	if (operation === 'add' && response.status === 200) {
		addedId = body.id;
	}
	const expected = await source.run(operation, input, actor);
	expect(response.status, JSON.stringify(body)).toBe(expected.status);
	if (expected.status === 500) {
		expect(body.error.code).toBe('INTERNAL_ERROR');
	} else {
		expect(body).toEqual(expected.body);
	}
	return { status: response.status, body };
}

async function compareEffects() {
	await drainHttpAppWork(app);
	const marker = ++fence;
	await resources.postingStream.broadcast('emojiFence', marker);
	await vi.waitFor(() => expect(messages).toContainEqual({ type: 'emojiFence', body: marker }));
	expect(messages.filter(message => /^emoji(Added|Updated|Deleted)$/.test(message.type))).toEqual(source.events);
	messages.length = 0;
	source.events.length = 0;
	const actual = await resources.dataSource.getRepository(MiModerationLog).find({ select: { userId: true, type: true, info: true } });
	const sortAudits = (entries: { type: string; info: { emojiId: string } }[]) => entries.sort((left, right) => left.type.localeCompare(right.type) || left.info.emojiId.localeCompare(right.info.emojiId));
	expect(sortAudits(normalize(actual))).toEqual(sortAudits(normalize(source.audits)));
	const rows = (db: typeof sourceDb) => db.getRepository(MiEmoji).find({ order: { id: 'ASC' } });
	expect(normalize(await rows(resources.dataSource))).toEqual(normalize(await rows(sourceDb)));
}

async function cachedNames() {
	const value = await resources.redis.get('singlecache:localEmojis');
	return JSON.parse(value!).map((row: MiEmoji) => row.name).sort();
}

test('add compares image selection, attributes, public listing, cache, guest broadcast and audit', async () => {
	const { body } = await compare('add', { name: 'wave', fileId: 'png', category: 'test', aliases: ['hello', 'hello'], license: 'CC-BY', isSensitive: true, localOnly: true, roleIdsThatCanBeUsedThisEmojiAsReaction: ['unknown', 'unknown'] });
	expect(body.url).toBe('https://img.test/resized');
	expect(await resources.dataSource.getRepository(MiEmoji).findOneByOrFail({ id: body.id })).toMatchObject({
		type: 'image/webp', originalUrl: 'https://img.test/original', updatedAt: expect.any(Date),
	});
	await compareEffects();
	expect(source.refreshes).toBe(1);
	expect(await cachedNames()).toContain('wave');
	expect(await resources.actorEmojis.local(['wave'])).toMatchObject([{ publicUrl: 'https://img.test/resized' }]);
	const response = await fetch(`${url}/api/emojis`);
	expect((await response.json()).emojis).toContainEqual(expect.objectContaining({ name: 'wave', url: body.url }));
});

test('add permits remote name coexistence, defaults attributes, and uses original file type without derivatives', async () => {
	const { body } = await compare('add', { name: 'remote', fileId: 'gif' });
	expect(body).toMatchObject({ category: null, aliases: [], license: null, isSensitive: false, localOnly: false, host: null, url: 'https://img.test/gif' });
	await compareEffects();
});

test.each([
	['add', { name: 'existing', fileId: 'missing' }, 400],
	['add', { name: 'existing', fileId: 'text' }, 400],
	['add', { name: 'different', fileId: 'text' }, 400],
	['add', { name: 'invalid-name', fileId: '_' }, 400],
	['update', { id: 'missing', fileId: 'missing' }, 400],
	['update', { id: 'missing' }, 400],
	['update', { name: 'remote' }, 400],
	['update', { id: 'local1', name: 'second' }, 400],
	['update', { id: '_', aliases: false }, 400],
	['delete', { id: 'missing' }, 500],
	['delete-bulk', { ids: ['_'] }, 400],
] as const)('%s matches the source failure for %j', async (operation, input, status) => {
	expect((await compare(operation, input)).status).toBe(status);
	await compareEffects();
	expect(source.refreshes).toBe(0);
});

test('update by name preserves omitted fields and accepts a non-image replacement as in the pinned callback', async () => {
	expect((await compare('update', { name: 'existing', fileId: 'text', category: null, localOnly: false })).status).toBe(204);
	await compareEffects();
	expect(await resources.actorEmojis.local(['existing'])).toMatchObject([{ publicUrl: 'https://img.test/text', type: 'text/plain', localOnly: false }]);
});

test('remote update by ID, rename broadcast order and before/after snapshots match the source', async () => {
	expect((await compare('update', { id: 'remote1', name: 'changed', aliases: ['changed'] })).status).toBe(204);
	expect(source.events).toMatchObject([{ type: 'emojiDeleted', body: { emojis: [{ name: 'remote' }] } }, { type: 'emojiAdded', body: { emoji: { name: 'changed', host: 'remote.test' } } }]);
	await compareEffects();
	expect(await cachedNames()).toEqual(['existing', 'second']);
});

test('rename keeps upstream anyOf validation when the supplied ID is valid', async () => {
	expect((await compare('update', { id: 'local1', name: 'hyphenated-name' })).status).toBe(204);
	await compareEffects();
	expect(await resources.actorEmojis.local(['existing', 'hyphenated-name'])).toMatchObject([{ name: 'hyphenated-name' }]);
});

test('single delete broadcasts the old URL and removes the warmed local cache entry', async () => {
	expect((await compare('delete', { id: 'local1' })).status).toBe(204);
	expect(source.events).toMatchObject([{ type: 'emojiDeleted', body: { emojis: [{ url: 'https://img.test/existing' }] } }]);
	await compareEffects();
	expect(await cachedNames()).toEqual(['second']);
});

test.each([{ ids: [] }, { ids: ['missing'] }, { ids: ['local1', 'missing', 'local1', 'remote1'] }])('bulk deletion preserves duplicate/missing handling for $ids', async ({ ids }) => {
	expect((await compare('delete-bulk', { ids })).status).toBe(204);
	expect(source.events).toHaveLength(1);
	expect(source.refreshes).toBe(1);
	await compareEffects();
});

test('bulk deletion preserves preceding audited deletes when a later row fails, and retry emits only remaining rows', async () => {
	const databases = [resources.dataSource, sourceDb];
	for (const db of databases) {
		await db.query('CREATE SEQUENCE emoji_delete_attempt');
		await db.query(`CREATE FUNCTION block_second_emoji_delete() RETURNS trigger LANGUAGE plpgsql AS $$
			BEGIN
				IF nextval('emoji_delete_attempt') = 2 THEN RAISE EXCEPTION 'second emoji delete rejected'; END IF;
				RETURN OLD;
			END $$`);
		await db.query('CREATE TRIGGER reject_second_emoji_delete BEFORE DELETE ON emoji FOR EACH ROW EXECUTE FUNCTION block_second_emoji_delete()');
	}
	try {
		expect((await compare('delete-bulk', { ids: ['local1', 'local2'] })).status).toBe(500);
		expect(source.audits).toHaveLength(1);
		expect(source.refreshes).toBe(0);
		await compareEffects();
		expect(await cachedNames()).toEqual(['existing', 'second']);
	} finally {
		for (const db of databases) {
			await db.query('DROP TRIGGER reject_second_emoji_delete ON emoji');
			await db.query('DROP FUNCTION block_second_emoji_delete()');
			await db.query('DROP SEQUENCE emoji_delete_attempt');
		}
	}
	expect((await compare('delete-bulk', { ids: ['local1', 'local2'] })).status).toBe(204);
	await compareEffects();
	expect(await cachedNames()).toEqual([]);
});

test.each(['add', 'update', 'delete', 'delete-bulk'] as const)('%s gates guests, moderators, suspended accounts and missing scopes before input', async operation => {
	for (const [actor, token] of [
		[null, null],
		[{ id: seed.actors.moderator.id }, seed.actors.moderator.token],
		[{ id: seed.actors.suspended.id, isSuspended: true, administrator: true }, seed.actors.suspended.token],
		[{ id: seed.actors.root.id, root: true, permission: ['read:admin:roles'] }, seed.actors.readScope.token],
	] satisfies [SourceActor, string | null][]) {
		expect((await compare(operation, {}, actor, token)).status).toBe(actor ? 403 : 401);
	}
	await compareEffects();
});

test('current custom emoji policy and a write-scoped credential permit mutation', async () => {
	expect((await compare('delete-bulk', { ids: ['local1'] }, { id: seed.actors.ordinary.id, policy: true, permission: ['write:admin:emoji'] }, 'emoji-write-permitted-token')).status).toBe(204);
	await compareEffects();
});
