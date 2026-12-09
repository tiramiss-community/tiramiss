/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiAccessToken, MiChannel, MiChannelFavorite, MiChannelFollowing, MiChannelMuting, MiDriveFile, MiNote, MiRole, MiRoleAssignment, MiUser } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { assertMigrationsApplied } from '../../src/platform/database/check-migrations.js';
import { assertSchemaMatches } from '../../src/platform/database/check-schema.js';
import { createTestLogger } from '../helpers/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { createTestDatabase } from '../helpers/database.js';
import corpus from '../../../../docs/superpowers/compatibility/channel-management/corpus.json' with { type: 'json' };
import observations from '../../../../docs/superpowers/compatibility/channel-management/observations.json' with { type: 'json' };
import type { Server } from 'node:http';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let url: string;
const tokens = { alice: 'chalicetoken1234', bob: 'channelbobtoken1' };
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createTestLogger('channels'));
	const manager = resources.dataSource.manager;
	await manager.getRepository(MiUser).insert(Object.entries(tokens).map(([id, token]) => ({ id, username: id, usernameLower: id, token })));
	await manager.getRepository(MiRole).insert({ id: 'modrole', name: 'moderator', description: '', updatedAt: new Date(), lastUsedAt: new Date(), isModerator: true });
	await manager.getRepository(MiDriveFile).insert([
		{ id: 'banner', userId: 'alice', storedInternal: true, name: 'banner.png', type: 'image/png', md5: 'banner', size: 10, url: 'https://files.test/banner' },
		{ id: 'otherbanner', userId: 'bob', storedInternal: true, name: 'other.png', type: 'image/png', md5: 'other', size: 10, url: 'https://files.test/other' },
	]);
	await manager.getRepository(MiNote).insert([{ id: 'note1', userId: 'alice', text: 'first', visibility: 'public' }, { id: 'note2', userId: 'alice', text: 'second', visibility: 'public' }]);
	await manager.getRepository(MiAccessToken).insert([
		{ id: 'writechannel', userId: 'alice', token: 'channel-write-scoped-token', hash: 'channel-write-scoped-token', permission: ['write:channels'] },
		{ id: 'readchannel', userId: 'alice', token: 'channel-read-scoped-token', hash: 'channel-read-scoped-token', permission: ['read:channels'] },
	]);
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
	await resources?.close(); await database?.close();
});

async function request(operation: string, input: object, token: string | null = tokens.alice, bearer?: string) {
	return fetch(`${url}/api/channels/${operation}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify({ i: token, ...input }) });
}

async function reset(moderator = false) {
	const manager = resources.dataSource.manager;
	await manager.getRepository(MiChannel).createQueryBuilder().delete().execute();
	await manager.getRepository(MiRoleAssignment).createQueryBuilder().delete().execute();
	await manager.getRepository(MiUser).update('alice', { isSuspended: false, movedToUri: null });
	if (moderator) {
		await manager.getRepository(MiRoleAssignment).insert({ id: 'modassignment', userId: 'bob', roleId: 'modrole' });
	}
	await manager.getRepository(MiChannel).insert({ ...corpus.row, lastNotedAt: new Date(corpus.row.lastNotedAt) });
}

for (const sample of corpus.cases) {
	const item = sample as typeof sample & { actorId?: string | null; moderator?: boolean; favorited?: boolean; fail?: string };
	if (item.fail) {
		continue;
	}
	test(`listening HTTP and PostgreSQL match source: ${item.id}`, async () => {
		await reset(item.moderator);
		if (item.favorited) {
			await resources.dataSource.getRepository(MiChannelFavorite).insert({ id: 'fav', userId: 'alice', channelId: 'channel' });
		}
		const actorId = 'actorId' in item ? item.actorId : 'alice';
		const response = await request(item.operation, item.input, actorId ? tokens[actorId as keyof typeof tokens] : null);
		const expected = observations.cases.find(row => row.id === item.id)! as { error?: { code?: string; id?: string; message?: string }; result?: Record<string, unknown>; rows: unknown[]; favorites: unknown[] };
		if (expected.error) {
			expect(response.status).toBe(expected.error.code ? 400 : 500);
			const result = await response.json();
			expect(result.error).toMatchObject(expected.error.code ? expected.error : { code: 'INTERNAL_ERROR' });
		} else if (expected.result) {
			expect(response.status).toBe(200);
			const result = await response.json();
			const { id, createdAt, pinnedNotes, ...rest } = result;
			const { id: _id, createdAt: _createdAt, pinnedNotes: wantedPins, ...wanted } = expected.result;
			expect(rest).toEqual(wanted);
			expect(createdAt).toBe(new Date(createIdCodec('aidx').createdAtFromId(id)).toISOString());
			if (wantedPins) {
				expect(pinnedNotes.map((note: { id: string }) => ({ id: note.id }))).toEqual(wantedPins);
			}
		} else {
			expect(response.status).toBe(204); expect(await response.text()).toBe('');
		}
		const rows = await resources.dataSource.getRepository(MiChannel).find({ order: { id: 'ASC' } });
		const actualRows = rows.map(({ user: _user, banner: _banner, ...row }) => ({ ...row, id: row.id === 'channel' ? row.id : corpus.newId }));
		expect(JSON.parse(JSON.stringify(actualRows.sort((a, b) => a.id.localeCompare(b.id))))).toEqual(expected.rows);
		const favorites = await resources.dataSource.getRepository(MiChannelFavorite).find();
		expect(favorites.map(row => ({ userId: row.userId, channelId: row.channelId }))).toEqual(expected.favorites);
	});
}
test('favorite is visible only to its viewer, follows and even expired mutes are packed from saved relations', async () => {
	await reset();
	const manager = resources.dataSource.manager;
	await manager.getRepository(MiChannelFollowing).insert({ id: 'following', followerId: 'alice', followeeId: 'channel' });
	await manager.getRepository(MiChannelMuting).insert({ id: 'muting', userId: 'alice', channelId: 'channel', expiresAt: new Date(0) });
	expect((await request('favorite', { channelId: 'channel' })).status).toBe(204);
	expect(await (await request('show', { channelId: 'channel' })).json()).toMatchObject({ isFavorited: true, isFollowing: true, isMuting: true, hasUnreadNote: false });
	expect(await (await request('show', { channelId: 'channel' }, tokens.bob)).json()).toMatchObject({ isFavorited: false, isFollowing: false, isMuting: false });
	const guest = await (await request('show', { channelId: 'channel' }, null)).json();
	expect(guest).not.toHaveProperty('isFavorited');
	expect(guest).not.toHaveProperty('isFollowing');
});
test('credentials and write scope gate mutations; show remains public and accepts authenticated read scopes', async () => {
	await reset();
	expect((await request('create', { name: 'new' }, null)).status).toBe(401);
	expect((await request('create', { name: 'new' }, 'invalidtoken')).status).toBe(401);
	expect((await request('create', { name: 'new' }, 'channel-read-scoped-token')).status).toBe(403);
	expect((await request('show', { channelId: 'channel' }, 'channel-read-scoped-token')).status).toBe(200);
	expect((await request('create', { name: 'new' }, 'invalidtoken', 'channel-write-scoped-token')).status).toBe(200);
});
test('suspended and moved mutation gates retain the source update exception', async () => {
	await reset();
	const users = resources.dataSource.getRepository(MiUser);
	await users.update('alice', { isSuspended: true });
	expect((await request('update', { channelId: 'channel', name: 'changed' })).status).toBe(403);
	expect((await request('show', { channelId: 'channel' })).status).toBe(200);
	await users.update('alice', { isSuspended: false, movedToUri: 'https://remote.test/users/moved' });
	for (const op of ['create', 'favorite', 'unfavorite']) {
		const response = await request(op, op === 'create' ? { name: 'new' } : { channelId: 'channel' });
		expect(response.status).toBe(403); expect((await response.json()).error.code).toBe('YOUR_ACCOUNT_MOVED');
	}
	expect((await request('update', { channelId: 'channel', name: 'changed' })).status).toBe(200);
});
test('synced channel favorite definition matches migrated schema and cascade deletion', async () => {
	await reset();
	await resources.dataSource.getRepository(MiChannelFavorite).insert({ id: 'fav', userId: 'alice', channelId: 'channel' });
	await assertMigrationsApplied(database.config.database);
	await assertSchemaMatches(database.config.database);
	await resources.dataSource.getRepository(MiChannel).delete('channel');
	expect(await resources.dataSource.getRepository(MiChannelFavorite).count()).toBe(0);
});
test('a failed pinned Note read fails update after the channel write has committed', async () => {
	await reset();
	await resources.dataSource.query('ALTER TABLE note RENAME TO unavailable_note');
	try {
		expect((await request('update', { channelId: 'channel', name: 'saved-before-pack' })).status).toBe(500);
		expect((await resources.dataSource.getRepository(MiChannel).findOneByOrFail({ id: 'channel' })).name).toBe('saved-before-pack');
	} finally {
		await resources.dataSource.query('ALTER TABLE unavailable_note RENAME TO note');
	}
});
test('update disappearance during post-write packing is an internal error, without recreating the channel', async () => {
	await reset();
	await resources.dataSource.query('CREATE FUNCTION remove_channel_after_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN DELETE FROM channel WHERE id = NEW.id; RETURN NEW; END $$');
	await resources.dataSource.query('CREATE TRIGGER remove_channel_after_update AFTER UPDATE ON channel FOR EACH ROW EXECUTE FUNCTION remove_channel_after_update()');
	try {
		expect((await request('update', { channelId: 'channel', name: 'removed' })).status).toBe(500);
		expect(await resources.dataSource.getRepository(MiChannel).count()).toBe(0);
	} finally {
		await resources.dataSource.query('DROP TRIGGER remove_channel_after_update ON channel');
		await resources.dataSource.query('DROP FUNCTION remove_channel_after_update()');
	}
});
test('Role canCreateChannel rejects before input validation and administrators bypass this policy', async () => {
	await reset();
	const roles = resources.dataSource.getRepository(MiRole);
	const assignments = resources.dataSource.getRepository(MiRoleAssignment);
	await roles.save({ id: 'denychannel', name: 'denied', description: '', updatedAt: new Date(), lastUsedAt: new Date(), policies: { canCreateChannel: { useDefault: false, priority: 1, value: false } } });
	await assignments.insert({ id: 'denyassignment', userId: 'alice', roleId: 'denychannel' });
	try {
		const denied = await request('create', {});
		expect(denied.status).toBe(403);
		expect((await denied.json()).error).toMatchObject({ code: 'ROLE_PERMISSION_DENIED', id: '7f86f06f-7e15-4057-8561-f4b6d4ac755a' });
		await roles.update('denychannel', { isAdministrator: true });
		expect((await request('create', { name: 'admin-created' })).status).toBe(200);
	} finally {
		await roles.delete('denychannel');
	}
});
test('production Redis charges the source create ten-per-hour user and guest quotas before validation', async () => {
	await reset();
	const previous = process.env.NODE_ENV;
	const originalUrl = url;
	process.env.NODE_ENV = 'production';
	const limited = createBackendHttpApp(resources, database.config);
	const listener = await listenHttp(limited, { port: 0 });
	url = `http://127.0.0.1:${(listener.address() as { port: number }).port}`;
	try {
		for (let i = 0; i < 10; i++) {
			expect((await request('create', {}, tokens.bob)).status).toBe(400);
		}
		const exceeded = await request('create', {}, tokens.bob);
		expect(exceeded.status).toBe(429);
		expect((await exceeded.json()).error.code).toBe('RATE_LIMIT_EXCEEDED');
		expect(exceeded.headers.get('Retry-After')).not.toBeNull();
		for (let i = 0; i < 10; i++) {
			expect((await request('create', {}, null)).status).toBe(401);
		}
		expect((await request('create', {}, null)).status).toBe(429);
		expect((await request('create', {}, tokens.alice)).status).toBe(400);
	} finally {
		await closeHttp(listener);
		await drainHttpAppWork(limited);
		url = originalUrl;
		if (previous === undefined) {
			delete process.env.NODE_ENV;
		} else {
			process.env.NODE_ENV = previous;
		}
	}
});

test('unrelated malformed upload policies do not fail channel update or favorite writes', async () => {
	await reset();
	const roles = resources.dataSource.getRepository(MiRole);
	await roles.save({
		id: 'uploadpolicy',
		name: 'malformed upload policy',
		description: '',
		updatedAt: new Date(),
		lastUsedAt: new Date(),
		policies: { uploadableFileTypes: { useDefault: false, priority: 1, value: null } },
	});
	await resources.dataSource
		.getRepository(MiRoleAssignment)
		.insert({ id: 'uploadassign', userId: 'alice', roleId: 'uploadpolicy' });
	try {
		expect((await request('update', { channelId: 'channel', name: 'unrelated-policy' })).status).toBe(200);
		expect((await request('favorite', { channelId: 'channel' })).status).toBe(204);
		expect(await resources.dataSource.getRepository(MiChannelFavorite).count()).toBe(1);
		expect((await request('unfavorite', { channelId: 'channel' })).status).toBe(204);
		expect(await resources.dataSource.getRepository(MiChannelFavorite).count()).toBe(0);
		expect((await request('create', { name: 'still-evaluates-create-policy' })).status).toBe(500);
		await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: true });
		for (const operation of ['update', 'favorite', 'unfavorite']) {
			expect((await request(operation, { channelId: 'channel', name: 'suspended' })).status).toBe(403);
		}
	} finally {
		await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false });
		await roles.delete('uploadpolicy');
	}
});
