/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { MiAccessToken, MiDriveFile, MiDriveFolder, MiModerationLog, MiRole, MiRoleAssignment, MiUser } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { createDriveFileMutationStore } from '../../src/platform/database/drive-file-update.js';
import { createPinnedDatabaseSource } from '../helpers/pinned-database-source.js';
import { createTestLogger as createLogger } from '../helpers/logger.js';
import { listenHttp, closeHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import type { Server } from 'node:http';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let seed: Awaited<ReturnType<typeof seedRoleHttp>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let origin: string;
let fileId: string; let otherId: string; let folderId: string; let otherFolderId: string; let unownedId: string;
let subscriber: ReturnType<typeof resources.redis.duplicate>;
let ordinarySubscriber: ReturnType<typeof resources.redis.duplicate>;
const events: unknown[] = []; const baseEvents: unknown[] = []; const logs: string[] = [];
const files = () => resources.dataSource.getRepository(MiDriveFile);
const audits = () => resources.dataSource.getRepository(MiModerationLog);

function call(operation: string, input: unknown, token: string | null = seed.actors.ordinary.token) {
	return fetch(`${origin}/api/drive/files/${operation}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(input) });
}

async function settled() {
	await drainHttpAppWork(app);
	await Promise.all([subscriber.ping(), ordinarySubscriber.ping()]);
}

beforeAll(async () => {
	database = await createTestDatabase(); await migrateDatabase(database.config.database);
	database.config.redisForPubsub = { ...database.config.redis, port: Number(process.env.BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT ?? 56380) };
	resources = await connectResources(database.config, createLogger('file-update-test', line => logs.push(line)));
	seed = await seedRoleHttp(resources.dataSource);
	const id = () => seed.codec.newId(Date.now());
	[fileId, otherId, folderId, otherFolderId, unownedId] = [id(), id(), id(), id(), id()];
	await resources.dataSource.getRepository(MiDriveFolder).insert([{ id: folderId, userId: seed.actors.ordinary.id, name: 'owner' }, { id: otherFolderId, userId: seed.actors.moderator.id, name: 'moderator' }]);
	const base = { storedInternal: true, name: 'original.png', type: 'image/png', md5: '0'.repeat(32), size: 1, url: 'https://storage/original', properties: { width: 10, height: 20, orientation: 6 } };
	await files().insert([{ ...base, id: fileId, userId: seed.actors.ordinary.id }, { ...base, id: otherId, userId: seed.actors.moderator.id }, { ...base, id: unownedId, userId: null }]);
	await resources.dataSource.getRepository(MiAccessToken).insert({ id: id(), userId: seed.actors.ordinary.id, token: 'file-write', hash: 'file-write-hash', permission: ['write:drive'] });
	subscriber = resources.redis.duplicate(database.config.redisForPubsub); ordinarySubscriber = resources.redis.duplicate();
	for (const sub of [subscriber, ordinarySubscriber]) {
		sub.on('message', (_channel: string, message: string) => (sub === subscriber ? events : baseEvents).push(JSON.parse(message)));
		await sub.subscribe('example.test');
	}
	app = createBackendHttpApp(resources, database.config); server = await listenHttp(app, { port: 0 });
	origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
beforeEach(async () => {
	await settled(); events.length = 0; baseEvents.length = 0;
	await audits().clear();
	await files().update([fileId, otherId, unownedId], { name: 'original.png', comment: null, isSensitive: false, folderId: null });
	await resources.dataSource.query('UPDATE meta SET policies = $1::jsonb', [JSON.stringify({})]);
});
afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	if (app) {
		await drainHttpAppWork(app);
	}
	await Promise.all([subscriber?.quit(), ordinarySubscriber?.quit()]);
	await resources?.close(); await database?.close();
});
test('pinned ordinary lookup and update pack retain the same slave routing with configured replica pools', async () => {
	// Both pools point at the isolated test DB: this measures routing, not delayed standby replay.
	const { host, port, database: name, username, password } = database.config.database;
	const config = { ...database.config.database, replicas: [{ host, port, database: name, username, password }] };
	const upstream = await createPinnedDatabaseSource(config).initialize();
	let next: ReturnType<typeof createDataSource> | undefined;
	try {
		next = await createDataSource(config).initialize();
		const sourceRouting = vi.spyOn(upstream, 'createQueryRunner');
		// The fixed DriveFileEntityService.pack uses this ordinary repository lookup.
		expect((await upstream.getRepository(MiDriveFile).findOneByOrFail({ id: fileId })).name).toBe('original.png');
		expect(sourceRouting.mock.calls.map(([mode]) => mode)).toEqual(['slave']);
		sourceRouting.mockRestore();
		const nextRouting = vi.spyOn(next, 'createQueryRunner');
		const store = createDriveFileMutationStore(next.manager, { url: database.config.url, createdAtFromId: seed.codec.createdAtFromId });
		await store.update(fileId, { name: 'committed.png' });
		expect(nextRouting.mock.results.map(result => result.value.mode)).toEqual(['master']);
		nextRouting.mockClear();
		expect(await store.pack(fileId, Date.now())).toMatchObject({ id: fileId, name: 'committed.png' });
		expect(nextRouting.mock.calls.map(([mode]) => mode)).toEqual(['slave', 'slave']);
		nextRouting.mockRestore();
	} finally {
		await Promise.all([next?.destroy(), upstream.destroy()]);
	}
});
test('owner saves fields and returns self pack before exact pubsub fileUpdated, without audit', async () => {
	const response = await call('update', { fileId, name: ' next.png ', comment: '', isSensitive: true, folderId }, 'file-write');
	expect(response.status).toBe(200); const body = await response.json();
	expect(body).toMatchObject({ id: fileId, name: ' next.png ', comment: '', isSensitive: true, folderId, userId: null, user: null, folder: null, url: 'https://storage/original', properties: { width: 10, height: 20, orientation: 6 } });
	expect(await files().findOneByOrFail({ id: fileId })).toMatchObject({ name: ' next.png ', comment: '', isSensitive: true, folderId });
	await settled();
	expect(events).toEqual([{ channel: `driveStream:${seed.actors.ordinary.id}`, message: { type: 'fileUpdated', body } }]);
	expect(baseEvents).toEqual([]); expect(await audits().count()).toBe(0);
	expect((await call('update', { fileId, comment: null, folderId: null })).status).toBe(200);
	expect(await files().findOneByOrFail({ id: fileId })).toMatchObject({ comment: null, folderId: null });
});
test.each(['moderator', 'administrator', 'root'])('%s changes another owner and appends mark/unmark snapshot after publication starts', async actor => {
	for (const isSensitive of [true, false]) {
		const response = await call('update', { fileId, isSensitive }, seed.actors[actor].token);
		expect(response.status).toBe(200); await settled();
		const entry = (await audits().find()).find(row => row.type === (isSensitive ? 'markSensitiveDriveFile' : 'unmarkSensitiveDriveFile'));
		expect(entry).toMatchObject({ userId: seed.actors[actor].id, info: { fileId, fileUserId: seed.actors.ordinary.id, fileUserUsername: 'ordinary', fileUserHost: null } });
	}
	expect(events).toHaveLength(2);
});
test('moderator changes owner attributes but folder belongs to file owner; self sensitive produces no audit', async () => {
	expect((await call('update', { fileId, name: 'admin.png', folderId }, seed.actors.moderator.token)).status).toBe(200);
	const bad = await call('update', { fileId, folderId: otherFolderId }, seed.actors.moderator.token);
	expect(bad.status).toBe(400); expect(await bad.json()).toHaveProperty('error.code', 'NO_SUCH_FOLDER');
	expect((await call('update', { fileId: otherId, isSensitive: true }, seed.actors.moderator.token)).status).toBe(200);
	await settled(); expect(await audits().count()).toBe(0);
});
test('unowned sensitive changes use base policy, no stream and nullable audit owner', async () => {
	expect((await call('update', { fileId: unownedId, isSensitive: true }, seed.actors.root.token)).status).toBe(200);
	await settled(); expect(events).toEqual([]);
	expect(await audits().find()).toMatchObject([{ type: 'markSensitiveDriveFile', info: { fileId: unownedId, fileUserId: null, fileUserUsername: null, fileUserHost: null } }]);
	await resources.dataSource.query('UPDATE meta SET policies = $1::jsonb', [JSON.stringify({ alwaysMarkNsfw: true })]);
	const response = await call('update', { fileId: unownedId, isSensitive: false }, seed.actors.root.token);
	expect(response.status).toBe(400); expect(await response.json()).toHaveProperty('error.code', 'RESTRICTED_BY_ROLE');
});
test.each(['owner', 'moderator'])('unowned file accepts an existing %s folder through the pinned null-ignore lookup', async owner => {
	const selectedFolderId = owner === 'owner' ? folderId : otherFolderId;
	// Fixed postgres.ts configures null:'ignore'; this is the source updateFile lookup against real PG.
	expect(resources.dataSource.options.invalidWhereValuesBehavior).toMatchObject({ null: 'ignore' });
	const sourceFolder = await resources.dataSource.getRepository(MiDriveFolder).findOneBy({ id: selectedFolderId, userId: null } as never);
	expect(sourceFolder?.id).toBe(selectedFolderId);
	const response = await call('update', { fileId: unownedId, folderId: selectedFolderId }, seed.actors.moderator.token);
	expect(response.status).toBe(200);
	expect(await response.json()).toMatchObject({ id: unownedId, folderId: selectedFolderId });
	expect((await files().findOneByOrFail({ id: unownedId })).folderId).toBe(selectedFolderId);
	await settled(); expect(events).toEqual([]); expect(await audits().count()).toBe(0);
});
test('unowned file rejects unknown folder after the source null-ignore lookup, without saving or side effects', async () => {
	const sourceFolder = await resources.dataSource.getRepository(MiDriveFolder).findOneBy({ id: 'missing', userId: null } as never);
	expect(sourceFolder).toBeNull();
	const response = await call('update', { fileId: unownedId, folderId: 'missing', name: 'unsaved.png' }, seed.actors.moderator.token);
	expect(response.status).toBe(400);
	expect(await response.json()).toMatchObject({ error: { code: 'NO_SUCH_FOLDER', id: 'ea8fb7a5-af77-4a08-b608-c0218176cd73' } });
	expect(await files().findOneByOrFail({ id: unownedId })).toMatchObject({ folderId: null, name: 'original.png' });
	await settled(); expect(events).toEqual([]); expect(await audits().count()).toBe(0);
});
test('alwaysMarkNsfw follows the owner conditional role and prevents moderator unmark, but not unchanged false', async () => {
	const roleId = seed.codec.newId(Date.now());
	await resources.dataSource.getRepository(MiRole).insert({ id: roleId, name: 'nsfw', description: '', target: 'conditional', condFormula: { id: 'bot', type: 'isBot' }, policies: { alwaysMarkNsfw: { priority: 2, useDefault: false, value: true } } as never, updatedAt: new Date(), lastUsedAt: new Date() });
	try {
		await resources.dataSource.getRepository(MiUser).update(seed.actors.ordinary.id, { isBot: true });
		expect((await call('update', { fileId, isSensitive: false })).status).toBe(200);
		await files().update(fileId, { isSensitive: true });
		for (const token of [seed.actors.ordinary.token, seed.actors.moderator.token]) {
			const response = await call('update', { fileId, isSensitive: false }, token);
			expect(response.status).toBe(400); expect(await response.json()).toHaveProperty('error.code', 'RESTRICTED_BY_ROLE');
		}
		await resources.dataSource.getRepository(MiUser).update(seed.actors.ordinary.id, { isBot: false });
		expect((await call('update', { fileId, isSensitive: false })).status).toBe(200);
	} finally {
		await resources.dataSource.getRepository(MiUser).update(seed.actors.ordinary.id, { isBot: false });
		await resources.dataSource.getRepository(MiRole).delete(roleId);
	}
});
test('owner NSFW policy expiration during file read permits unmark using the current policy time', async () => {
	const roleId = seed.codec.newId(Date.now());
	await resources.dataSource.getRepository(MiRole).insert({
		id: roleId, name: 'temporary-owner-nsfw', description: '',
		policies: { alwaysMarkNsfw: { priority: 2, useDefault: false, value: true } } as never,
		updatedAt: new Date(), lastUsedAt: new Date(),
	});
	await resources.dataSource.getRepository(MiRoleAssignment).insert({
		id: seed.codec.newId(Date.now()), userId: seed.actors.ordinary.id, roleId, expiresAt: new Date(Date.now() + 60000),
	});
	await files().update(fileId, { isSensitive: true });
	let release!: () => void;
	let started!: () => void;
	const gate = new Promise<void>(resolve => {
		release = resolve;
	});
	const reading = new Promise<void>(resolve => {
		started = resolve;
	});
	const read = files().findOneBy.bind(files());
	const hold = vi.spyOn(files(), 'findOneBy').mockImplementationOnce(async where => {
		started();
		await gate;
		return read(where);
	});
	try {
		const response = call('update', { fileId, isSensitive: false });
		await reading;
		// This expiry is after handler entry and before getUserPolicies begins.
		const requestTimeUpperBound = Date.now();
		await vi.waitUntil(() => Date.now() > requestTimeUpperBound, { timeout: 1000, interval: 1 });
		const expiresAt = new Date(Date.now());
		expect(expiresAt.getTime()).toBeGreaterThan(requestTimeUpperBound);
		await new Promise(resolve => setTimeout(resolve, 30));
		await resources.dataSource.getRepository(MiRoleAssignment).update({ roleId, userId: seed.actors.ordinary.id }, { expiresAt });
		release();
		expect((await response).status).toBe(200);
		await settled();
		expect((await files().findOneByOrFail({ id: fileId })).isSensitive).toBe(false);
		expect(events).toHaveLength(1);
		expect(await audits().count()).toBe(0);
	} finally {
		release();
		hold.mockRestore();
		await resources.dataSource.getRepository(MiRole).delete(roleId);
	}
});
test('bulk does not evaluate actor policy and moderator privilege ignores unrelated malformed policy', async () => {
	const roleId = seed.codec.newId(Date.now());
	await resources.dataSource.getRepository(MiRole).insert({ id: roleId, name: 'malformed-unrelated-policy', description: '', policies: { uploadableFileTypes: { priority: 2, useDefault: false, value: null } } as never, updatedAt: new Date(), lastUsedAt: new Date() });
	await resources.dataSource.getRepository(MiRoleAssignment).insert({ id: seed.codec.newId(Date.now()), userId: seed.actors.moderator.id, roleId });
	try {
		expect((await call('move-bulk', { fileIds: [otherId], folderId: otherFolderId }, seed.actors.moderator.token)).status).toBe(204);
		expect((await files().findOneByOrFail({ id: otherId })).folderId).toBe(otherFolderId);
		expect((await call('update', { fileId, name: 'mod-privilege.png' }, seed.actors.moderator.token)).status).toBe(200);
		expect((await files().findOneByOrFail({ id: fileId })).name).toBe('mod-privilege.png');
	} finally {
		await resources.dataSource.getRepository(MiRole).delete(roleId);
	}
});
test('moderator expiration during pack preserves save/event but suppresses the later audit', async () => {
	const roleId = seed.codec.newId(Date.now());
	await resources.dataSource.getRepository(MiRole).insert({ id: roleId, name: 'temporary-moderator', description: '', isModerator: true, updatedAt: new Date(), lastUsedAt: new Date() });
	await resources.dataSource.getRepository(MiRoleAssignment).insert({ id: seed.codec.newId(Date.now()), userId: seed.actors.ordinary.id, roleId, expiresAt: new Date(Date.now() + 60000) });
	let release!: () => void;
	let started!: () => void;
	const gate = new Promise<void>(resolve => {
		release = resolve;
	});
	const packing = new Promise<void>(resolve => {
		started = resolve;
	});
	let reads = 0;
	const read = files().findOneBy.bind(files());
	const hold = vi.spyOn(files(), 'findOneBy').mockImplementation(async where => {
		if ('id' in where && where.id === otherId && ++reads === 2) {
			started(); await gate;
		}
		return read(where);
	});
	try {
		const response = call('update', { fileId: otherId, isSensitive: true });
		await packing;
		// Set an expiry between request start and the second privilege check.
		const requestTimeUpperBound = Date.now();
		await vi.waitUntil(() => Date.now() > requestTimeUpperBound, { timeout: 1000, interval: 1 });
		const expiresAt = new Date(Date.now());
		expect(expiresAt.getTime()).toBeGreaterThan(requestTimeUpperBound);
		await new Promise(resolve => setTimeout(resolve, 30));
		await resources.dataSource.getRepository(MiRoleAssignment).update({ roleId, userId: seed.actors.ordinary.id }, { expiresAt });
		release();
		expect((await response).status).toBe(200);
		await settled();
		expect((await files().findOneByOrFail({ id: otherId })).isSensitive).toBe(true);
		expect(events).toHaveLength(1); expect(await audits().count()).toBe(0);
	} finally {
		release(); hold.mockRestore(); await resources.dataSource.getRepository(MiRole).delete(roleId);
	}
});
test('expired policy role is ignored', async () => {
	const roleId = seed.codec.newId(Date.now());
	await resources.dataSource.getRepository(MiRole).insert({ id: roleId, name: 'expired-nsfw', description: '', policies: { alwaysMarkNsfw: { priority: 2, useDefault: false, value: true } } as never, updatedAt: new Date(), lastUsedAt: new Date() });
	await resources.dataSource.getRepository(MiRoleAssignment).insert({ id: seed.codec.newId(Date.now()), userId: seed.actors.ordinary.id, roleId, expiresAt: new Date(0) });
	try {
		await files().update(fileId, { isSensitive: true });
		expect((await call('update', { fileId, isSensitive: false })).status).toBe(200);
	} finally {
		await resources.dataSource.getRepository(MiRole).delete(roleId);
	}
});
test('exact endpoint errors and validation do not save or publish', async () => {
	for (const [input, code, id] of [
		[{ fileId: 'missing', name: '' }, 'NO_SUCH_FILE', 'e7778c7e-3af9-49cd-9690-6dbc3e6c972d'],
		[{ fileId: otherId, name: '' }, 'ACCESS_DENIED', '01a53b27-82fc-445b-a0c1-b558465a8ed2'],
		[{ fileId, name: '../bad' }, 'INVALID_FILE_NAME', '395e7156-f9f0-475e-af89-53c3c23080c2'],
		[{ fileId, folderId: otherFolderId }, 'NO_SUCH_FOLDER', 'ea8fb7a5-af77-4a08-b608-c0218176cd73'],
	] as const) {
		const before = await files().find({ order: { id: 'ASC' } });
		const response = await call('update', input); expect(response.status).toBe(400); expect(await response.json()).toMatchObject({ error: { code, id } });
		expect(await files().find({ order: { id: 'ASC' } })).toEqual(before);
	}
	for (const input of [{ fileId, comment: 'x'.repeat(513) }, { fileId, name: null }, { fileId, isSensitive: null }]) {
		const before = await files().find({ order: { id: 'ASC' } });
		const response = await call('update', input); expect(response.status).toBe(400); expect(await response.json()).toHaveProperty('error.code', 'INVALID_PARAM');
		expect(await files().find({ order: { id: 'ASC' } })).toEqual(before);
	}
	await settled(); expect(events).toEqual([]); expect(await audits().count()).toBe(0);
});
test.each(['update', 'move-bulk'])('%s gates credentials, scope and suspension before input', async operation => {
	for (const [token, status, code] of [[null, 401, 'CREDENTIAL_REQUIRED'], ['invalid', 401, 'AUTHENTICATION_FAILED'], [seed.actors.readScope.token, 403, 'PERMISSION_DENIED'], [seed.actors.suspended.token, 403, 'YOUR_ACCOUNT_SUSPENDED']] as const) {
		const response = await call(operation, {}, token); expect(response.status).toBe(status); expect(await response.json()).toHaveProperty('error.code', code);
	}
});
test('bulk updates only own rows, root default/null, no events or audit even for moderator', async () => {
	const input = { fileIds: [fileId, otherId, unownedId, 'missing'], folderId };
	expect((await call('move-bulk', input)).status).toBe(204);
	expect((await files().findOneByOrFail({ id: fileId })).folderId).toBe(folderId);
	for (const id of [otherId, unownedId]) {
		expect((await files().findOneByOrFail({ id })).folderId).toBeNull();
	}
	for (const folder of [{}, { folderId: null }]) {
		await files().update(fileId, { folderId });
		expect((await files().findOneByOrFail({ id: fileId })).folderId).toBe(folderId);
		expect((await call('move-bulk', { fileIds: [fileId], ...folder })).status).toBe(204);
		expect((await files().findOneByOrFail({ id: fileId })).folderId).toBeNull();
	}
	expect((await call('move-bulk', { fileIds: [fileId, otherId], folderId: otherFolderId }, seed.actors.moderator.token)).status).toBe(204);
	expect((await files().findOneByOrFail({ id: fileId })).folderId).toBeNull();
	expect((await files().findOneByOrFail({ id: otherId })).folderId).toBe(otherFolderId);
	await settled(); expect(events).toEqual([]); expect(await audits().count()).toBe(0);
});
test('bulk rejects foreign/missing folder internally and array constraints without write', async () => {
	for (const folder of [otherFolderId, 'missing']) {
		const response = await call('move-bulk', { fileIds: [fileId], folderId: folder });
		expect(response.status).toBe(500); expect(await response.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR', info: { e: { code: 'EntityNotFoundError' } } } });
	}
	for (const ids of [[], [fileId, fileId], Array.from({ length: 101 }, (_, i) => `id${i}`)]) {
		expect((await call('move-bulk', { fileIds: ids })).status).toBe(400);
	}
	expect((await files().findOneByOrFail({ id: fileId })).folderId).toBeNull(); await settled(); expect(events).toEqual([]);
});
test('PostgreSQL write failure suppresses pack/event/audit; no-op fails like upstream TypeORM', async () => {
	await resources.dataSource.query('ALTER TABLE drive_file ADD CONSTRAINT file_update_test CHECK (name <> \'rejected.png\')');
	try {
		expect((await call('update', { fileId, name: 'rejected.png', isSensitive: true }, seed.actors.moderator.token)).status).toBe(500);
		expect((await files().findOneByOrFail({ id: fileId })).name).toBe('original.png');
	} finally {
		await resources.dataSource.query('ALTER TABLE drive_file DROP CONSTRAINT file_update_test');
	}
	expect((await call('update', { fileId })).status).toBe(500);
	await settled(); expect(events).toEqual([]); expect(await audits().count()).toBe(0);
});
test('pack read failure retains save but suppresses publication and audit', async () => {
	const original = files().findOneBy.bind(files()); let reads = 0;
	const fail = vi.spyOn(files(), 'findOneBy').mockImplementation(async where => {
		if ('id' in where && where.id === fileId && ++reads === 2) {
			throw Error('pack unavailable');
		}
		return original(where);
	});
	try {
		expect((await call('update', { fileId, name: 'saved.png', isSensitive: true }, seed.actors.moderator.token)).status).toBe(500);
	} finally {
		fail.mockRestore();
	}
	expect(await files().findOneByOrFail({ id: fileId })).toMatchObject({ name: 'saved.png', isSensitive: true });
	await settled(); expect(events).toEqual([]); expect(await audits().count()).toBe(0);
});
test('owner read fails after save and event start, suppressing audit but preserving the prior effects', async () => {
	const owners = resources.dataSource.getRepository(MiUser);
	const fail = vi.spyOn(owners, 'findOneByOrFail').mockRejectedValueOnce(Error('owner unavailable'));
	try {
		expect((await call('update', { fileId, isSensitive: true }, seed.actors.moderator.token)).status).toBe(500);
	} finally {
		fail.mockRestore();
	}
	await settled();
	expect((await files().findOneByOrFail({ id: fileId })).isSensitive).toBe(true);
	expect(events).toHaveLength(1); expect(await audits().count()).toBe(0);
});
test('bulk PostgreSQL write rejection rolls back both owned rows and never publishes', async () => {
	const secondId = seed.codec.newId(Date.now());
	const original = await files().findOneByOrFail({ id: fileId });
	await files().insert({ ...original, id: secondId });
	// The first row can move; only the second row's new folder violates this constraint.
	await resources.dataSource.query(`ALTER TABLE drive_file ADD CONSTRAINT bulk_update_test CHECK (id <> '${secondId}' OR "folderId" IS NULL)`);
	try {
		expect((await call('move-bulk', { fileIds: [fileId, secondId], folderId })).status).toBe(500);
		for (const id of [fileId, secondId]) {
			expect((await files().findOneByOrFail({ id })).folderId).toBeNull();
		}
	} finally {
		await resources.dataSource.query('ALTER TABLE drive_file DROP CONSTRAINT bulk_update_test');
		await files().delete(secondId);
	}
	await settled(); expect(events).toEqual([]); expect(await audits().count()).toBe(0);
});
test('publish and audit failures remain non-waiting and cannot undo save or HTTP success', async () => {
	const failPublish = vi.spyOn(resources.postingStream, 'drive').mockRejectedValueOnce(Error('pubsub unavailable'));
	const failAudit = vi.spyOn(audits(), 'createQueryBuilder').mockImplementationOnce(() => {
		throw Error('audit unavailable');
	});
	try {
		expect((await call('update', { fileId, isSensitive: true }, seed.actors.moderator.token)).status).toBe(200); await settled();
	} finally {
		failPublish.mockRestore(); failAudit.mockRestore();
	}
	expect((await files().findOneByOrFail({ id: fileId })).isSensitive).toBe(true);
	expect(logs.filter(line => line.includes('drive-file.effect-failed')).length).toBe(2);
});
test('moderation audit ID uses audit start time after a delayed owner read', async () => {
	let release!: () => void;
	let started!: () => void;
	const gate = new Promise<void>(resolve => {
		release = resolve;
	});
	const ownerStarted = new Promise<void>(resolve => {
		started = resolve;
	});
	const owners = resources.dataSource.getRepository(MiUser);
	const read = owners.findOneByOrFail.bind(owners);
	const hold = vi.spyOn(owners, 'findOneByOrFail').mockImplementationOnce(async where => {
		started();
		await gate;
		return read(where);
	});
	try {
		const response = call('update', { fileId, isSensitive: true }, seed.actors.moderator.token);
		await ownerStarted;
		await new Promise(resolve => setTimeout(resolve, 40));
		const releasedAt = Date.now();
		release();
		expect((await response).status).toBe(200);
		await settled();
		const [audit] = await audits().find();
		expect(seed.codec.createdAtFromId(audit.id)).toBeGreaterThanOrEqual(releasedAt);
	} finally {
		release(); hold.mockRestore();
	}
});
test('HTTP responds while publication is delayed; drain waits for the started event', async () => {
	let release!: () => void;
	const gate = new Promise<void>(resolve => {
		release = resolve;
	});
	const send = resources.postingStream.drive.bind(resources.postingStream);
	const hold = vi.spyOn(resources.postingStream, 'drive').mockImplementationOnce(async (...args) => {
		await gate;
		await send(...args);
	});
	let draining: Promise<void> | undefined;
	let timeout: ReturnType<typeof setTimeout> | undefined;
	const response = call('update', { fileId, name: 'delayed.png' });
	try {
		const deadline = new Promise<never>((_, reject) => {
			timeout = setTimeout(() => reject(Error('HTTP waited for delayed publication')), 3000);
		});
		expect((await Promise.race([response, deadline])).status).toBe(200);
		let complete = false;
		draining = settled().then(() => {
			complete = true;
		});
		await new Promise(resolve => setTimeout(resolve, 30)); expect(complete).toBe(false); expect(events).toEqual([]);
		release(); await draining; expect(events).toHaveLength(1);
	} finally {
		clearTimeout(timeout);
		release();
		try {
			await response;
			await draining;
		} finally {
			hold.mockRestore();
		}
	}
});
