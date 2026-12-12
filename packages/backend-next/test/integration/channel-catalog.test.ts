/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { MiAccessToken, MiChannel, MiChannelFavorite, MiChannelFollowing, MiChannelMuting, MiDriveFile, MiMeta, MiNote, MiUser } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { pinnedCatalogEndpoint } from '../helpers/channel-catalog-source.js';
import { createTestDatabase } from '../helpers/database.js';
import { createTestLogger } from '../helpers/logger.js';
import type { CatalogEndpoint } from '../helpers/channel-catalog-source.js';
import type { Server } from 'node:http';

const operations = ['search', 'owned', 'my-favorites', 'featured'] as const;
const ids = createIdCodec('aidx');
const tokens = {
	alice: 'catalognativetok',
	bob: 'catalognativebob',
	read: 'channel-catalog-read-scoped',
	write: 'channel-catalog-write-scoped',
};
const actorIds = { alice: 'alice', bob: 'bob', read: 'alice', write: 'alice' };
const epoch = Date.UTC(2026, 10, 2);
const at = (minutes: number) => epoch + minutes * 60_000;
const last = (minutes: number) => new Date(at(minutes));
const channelIds = Array.from({ length: 18 }, (_, index) => ids.newId(at(index + 1)));
const [descriptionMatch, nameMatch, literalMatch, wildcardControl, archived, untouched, ...recent] = channelIds;

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let url: string;
const oracle = new Map<CatalogEndpoint, ReturnType<typeof pinnedCatalogEndpoint>>();

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createTestLogger('channel-catalog'));
	const manager = resources.dataSource.manager;
	await manager.getRepository(MiUser).insert([
		{ id: 'alice', username: 'alice', usernameLower: 'alice', token: tokens.alice, movedToUri: 'https://remote.test/users/alice' },
		{ id: 'bob', username: 'bob', usernameLower: 'bob', token: tokens.bob },
	]);
	await manager.getRepository(MiAccessToken).insert([
		{ id: 'catalogread', userId: 'alice', token: tokens.read, hash: tokens.read, permission: ['read:channels'] },
		{ id: 'catalogwrite', userId: 'alice', token: tokens.write, hash: tokens.write, permission: ['write:channels'] },
	]);
	await manager.getRepository(MiDriveFile).insert({
		id: 'banner', userId: 'alice', isLink: true, storedInternal: false, name: 'banner.png',
		type: 'image/png', url: 'https://files.test/banner.png', md5: 'banner', size: 10,
	});
	await manager.getRepository(MiNote).insert({ id: 'existingpin', userId: 'alice', visibility: 'public', text: 'pin' });
	await manager.getRepository(MiChannel).insert([
		{ id: descriptionMatch, userId: 'alice', name: 'Description match', description: 'ViOlEt only in description', lastNotedAt: last(50) },
		{
			id: nameMatch, userId: 'alice', name: 'VIOLET in name', bannerId: 'banner',
			pinnedNoteIds: ['missingpin', 'existingpin'], lastNotedAt: last(80), usersCount: 3, notesCount: 7,
			color: '#eeaa11', isSensitive: true, allowRenoteToExternal: false,
		},
		{ id: literalMatch, userId: 'bob', name: 'Violet 50%_\\', lastNotedAt: last(40) },
		{ id: wildcardControl, userId: 'alice', name: 'Violet 50AB', lastNotedAt: last(39) },
		{ id: archived, userId: 'alice', name: 'Violet archived', isArchived: true, lastNotedAt: last(1000) },
		{ id: untouched, userId: null, name: 'Violet untouched' },
		...recent.map((id, index) => ({ id, userId: 'alice', name: 'Recently active ' + index, lastNotedAt: last(60 - index) })),
	]);
	await manager.getRepository(MiChannelFavorite).insert([
		{ id: 'aactive', userId: 'alice', channelId: nameMatch },
		{ id: 'barchived', userId: 'alice', channelId: archived },
		{ id: 'cbob', userId: 'bob', channelId: literalMatch },
	]);
	await manager.getRepository(MiChannelFollowing).insert({ id: 'afollowing', followerId: 'alice', followeeId: nameMatch });
	await manager.getRepository(MiChannelMuting).insert({ id: 'amuting', userId: 'alice', channelId: nameMatch, expiresAt: last(-1) });

	for (const operation of operations) {
		oracle.set(operation, pinnedCatalogEndpoint(operation, manager, ids));
	}
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	url = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
});

afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	if (app) {
		await drainHttpAppWork(app);
	}
	await resources?.close();
	await database?.close();
});

type Actor = keyof typeof tokens;

async function request(operation: CatalogEndpoint, input: unknown, actor?: Actor, bearer?: string) {
	const headers = new Headers({ 'Content-Type': 'application/json' });
	if (bearer) {
		headers.set('Authorization', 'Bearer ' + bearer);
	}
	return fetch(url + '/api/channels/' + operation, {
		method: 'POST',
		headers,
		body: JSON.stringify(actor ? { ...(input as object), i: tokens[actor] } : input),
	});
}

const successful: { label: string; operation: CatalogEndpoint; input: object; actor?: Actor; expected: string[] }[] = [
	{ label: 'default search matches names and descriptions case-insensitively', operation: 'search', input: { query: 'violet' }, expected: [untouched, wildcardControl, literalMatch, nameMatch, descriptionMatch] },
	{ label: 'name-only search skips descriptions and archived channels', operation: 'search', input: { query: 'violet', type: 'nameOnly' }, expected: [untouched, wildcardControl, literalMatch, nameMatch] },
	{ label: 'search treats percent literally', operation: 'search', input: { query: '%' }, expected: [literalMatch] },
	{ label: 'search treats underscore literally', operation: 'search', input: { query: '_' }, expected: [literalMatch] },
	{ label: 'search treats backslash literally', operation: 'search', input: { query: '\\' }, expected: [literalMatch] },
	{ label: 'empty query uses the default five-row page', operation: 'search', input: { query: '' }, expected: recent.slice(-5).reverse() },
	{ label: 'search sinceId alone returns ascending IDs', operation: 'search', input: { query: 'violet', sinceId: descriptionMatch, limit: 2 }, expected: [nameMatch, literalMatch] },
	{ label: 'search untilId is exclusive and returns descending IDs', operation: 'search', input: { query: 'violet', untilId: wildcardControl }, expected: [literalMatch, nameMatch, descriptionMatch] },
	{ label: 'search between two IDs returns descending IDs', operation: 'search', input: { query: 'violet', sinceId: descriptionMatch, untilId: wildcardControl }, expected: [literalMatch, nameMatch] },
	{ label: 'search date bounds are exclusive and return descending IDs', operation: 'search', input: { query: 'violet', sinceDate: at(1.5), untilDate: at(3.5) }, actor: 'write', expected: [literalMatch, nameMatch] },
	{ label: 'search sinceDate returns ascending IDs', operation: 'search', input: { query: 'violet', sinceDate: at(1.5), limit: 2 }, expected: [nameMatch, literalMatch] },
	{ label: 'search untilDate returns descending IDs', operation: 'search', input: { query: 'violet', untilDate: at(3.5) }, expected: [literalMatch, nameMatch, descriptionMatch] },
	{ label: 'search ID takes precedence over both dates', operation: 'search', input: { query: 'violet', sinceId: literalMatch, sinceDate: at(100), untilDate: at(0.5) }, expected: [wildcardControl, untouched] },
	{ label: 'search zero date has no bound', operation: 'search', input: { query: 'violet', sinceDate: 0, limit: 1 }, expected: [untouched] },
	{ label: 'search without matches returns an empty list', operation: 'search', input: { query: 'absent' }, expected: [] },
	{ label: 'owned defaults to the viewer’s active channels and five rows', operation: 'owned', input: {}, actor: 'alice', expected: recent.slice(-5).reverse() },
	{ label: 'owned combines caller ownership and cursor bounds', operation: 'owned', input: { sinceId: descriptionMatch, untilId: untouched, limit: 100 }, actor: 'read', expected: [wildcardControl, nameMatch] },
	{ label: 'owned applies date cursors and ascending ordering', operation: 'owned', input: { sinceDate: at(1.5), limit: 2 }, actor: 'alice', expected: [nameMatch, wildcardControl] },
	{ label: 'owned excludes other owners after the cursor', operation: 'owned', input: { sinceId: literalMatch }, actor: 'bob', expected: [] },
	{ label: 'my-favorites keeps archived channels and ignores pagination-like fields', operation: 'my-favorites', input: { limit: 1, sinceId: 'z' }, actor: 'alice', expected: [nameMatch, archived] },
	{ label: 'my-favorites only returns the caller’s favorites', operation: 'my-favorites', input: {}, actor: 'bob', expected: [literalMatch] },
	{ label: 'featured gets the ten most recently noted active channels', operation: 'featured', input: { limit: 1 }, expected: [nameMatch, ...recent.slice(0, 9)] },
	{ label: 'featured also renders the viewer’s relationships with an unrelated token scope', operation: 'featured', input: {}, actor: 'write', expected: [nameMatch, ...recent.slice(0, 9)] },
];

test.each(successful)('$label', async ({ operation, input, actor, expected }) => {
	const source = oracle.get(operation)!;
	const ps = structuredClone(input);
	expect(source.validate(ps)).toBe(true);
	const reference = await source.execute(ps, actor ? { id: actorIds[actor] } : null);
	const response = await request(operation, input, actor);
	expect(response.status).toBe(200);
	const body = await response.json() as { id: string }[];
	if (operation === 'my-favorites') {
		expect(body).toHaveLength(expected.length);
		expect(body).toEqual(expect.arrayContaining(reference));
		expect(body.map(row => row.id)).toEqual(expect.arrayContaining(expected));
	} else {
		expect(body).toEqual(reference);
		expect(body.map(row => row.id)).toEqual(expected);
	}
});

test('compact rendering preserves pinned IDs and raw relationship rows', async () => {
	const response = await request('search', { query: 'VIOLET in name' }, 'alice');
	expect(response.status).toBe(200);
	const [channel] = await response.json() as Record<string, unknown>[];
	expect(channel).toMatchObject({
		id: nameMatch, createdAt: last(2).toISOString(), bannerUrl: 'https://files.test/banner.png',
		pinnedNoteIds: ['missingpin', 'existingpin'], isFollowing: true, isFavorited: true, isMuting: true,
		hasUnreadNote: false,
	});
	expect(channel).not.toHaveProperty('pinnedNotes');
	const guest = await request('search', { query: 'VIOLET in name' });
	const [visible] = await guest.json() as Record<string, unknown>[];
	for (const key of ['isFollowing', 'isFavorited', 'isMuting', 'hasUnreadNote', 'pinnedNotes']) {
		expect(visible).not.toHaveProperty(key);
	}
});

const invalid = [
	['search', {}, undefined],
	['search', { query: null }, undefined],
	['search', { query: 'violet', type: 'other' }, undefined],
	['search', { query: '', limit: 0 }, undefined],
	['search', { query: '', sinceId: 'hyphen-id' }, undefined],
	['owned', { untilDate: 1.5 }, 'alice'],
	['owned', { limit: 101 }, 'alice'],
	['featured', [], undefined],
] as const;

test.each(invalid)('invalid %s input %j matches the source validation', async (operation, input, actor) => {
	const source = oracle.get(operation)!;
	expect(source.validate(structuredClone(input))).toBe(false);
	const [error] = source.validate.errors!;
	const response = await request(operation, input, actor);
	expect(response.status).toBe(400);
	expect(await response.json()).toMatchObject({
		error: { code: 'INVALID_PARAM', info: { param: error.schemaPath, reason: error.message } },
	});
});

test('my-favorites rejects a non-object body with Bearer authentication', async () => {
	const source = oracle.get('my-favorites')!;
	expect(source.validate([])).toBe(false);
	const response = await request('my-favorites', [], undefined, tokens.read);
	expect(response.status).toBe(400);
	expect(await response.json()).toMatchObject({ error: { code: 'INVALID_PARAM', info: { param: '#/type' } } });
});

test.each(operations)('%s exposes the pinned endpoint access and method', async operation => {
	const { meta } = oracle.get(operation)!;
	const path = url + '/api/channels/' + operation;
	expect(meta.allowGet).toBeUndefined();
	const get = await fetch(path);
	expect(get.status).toBe(405);

	const input = operation === 'search' ? { query: 'absent' } : {};
	const guest = await request(operation, input);
	const wrongScope = await request(operation, input, 'write');
	if (meta.requireCredential) {
		expect(meta.kind).toBe('read:channels');
		expect(guest.status).toBe(401);
		expect(await guest.json()).toMatchObject({ error: { code: 'CREDENTIAL_REQUIRED' } });
		expect(wrongScope.status).toBe(403);
		expect(await wrongScope.json()).toMatchObject({ error: { code: 'PERMISSION_DENIED' } });
	} else {
		expect(meta.kind).toBeUndefined();
		expect(guest.status).toBe(200);
		expect(wrongScope.status).toBe(200);
	}
	const badToken = await request(operation, input, undefined, 'invalid-catalog-token');
	expect(badToken.status).toBe(401);
	expect(await badToken.json()).toMatchObject({ error: { code: 'AUTHENTICATION_FAILED' } });
});

test('suspension precedes scopes and validation in private lists, and public lists still render', async () => {
	const users = resources.dataSource.getRepository(MiUser);
	await users.update('alice', { isSuspended: true });
	try {
		for (const operation of ['owned', 'my-favorites'] as const) {
			const response = await request(operation, { limit: 0 }, 'write');
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({ error: { code: 'YOUR_ACCOUNT_SUSPENDED' } });
		}
		expect((await request('search', { query: '' }, 'alice')).status).toBe(200);
		expect((await request('featured', {}, 'alice')).status).toBe(200);
	} finally {
		await users.update('alice', { isSuspended: false });
	}
});

test('an unfavorite and cascading channel removal are visible on the next list', async () => {
	const before = await request('my-favorites', {}, 'bob');
	expect(await before.json()).toHaveLength(1);
	const result = await requestFavoriteWrite('unfavorite', literalMatch, 'bob');
	expect(result.status).toBe(204);
	expect(await (await request('my-favorites', {}, 'bob')).json()).toEqual([]);
	expect((await requestFavoriteWrite('favorite', literalMatch, 'bob')).status).toBe(204);
	const channels = resources.dataSource.getRepository(MiChannel);
	const saved = await channels.findOneByOrFail({ id: literalMatch });
	try {
		await channels.delete(literalMatch);
		expect(await (await request('my-favorites', {}, 'bob')).json()).toEqual([]);
		expect(await oracle.get('my-favorites')!.execute({}, { id: 'bob' })).toEqual([]);
	} finally {
		await channels.insert(saved);
		await resources.dataSource.getRepository(MiChannelFavorite).insert({ id: 'cbob', userId: 'bob', channelId: literalMatch });
	}
});

function requestFavoriteWrite(operation: 'favorite' | 'unfavorite', channelId: string, actor: Actor) {
	return fetch(url + '/api/channels/' + operation, {
		method: 'POST', headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ i: tokens[actor], channelId }),
	});
}

test('a dangling banner and a dangling favorite fail the whole list like the pinned packer', async () => {
	const runner = resources.dataSource.createQueryRunner();
	await runner.connect();
	try {
		await runner.query("SET session_replication_role = 'replica'");
		await runner.manager.getRepository(MiChannel).update(nameMatch, { bannerId: 'missingbanner' });
		await runner.manager.getRepository(MiChannelFavorite).insert({ id: 'dangling', userId: 'bob', channelId: 'missingchannel' });
	} finally {
		await runner.query('RESET session_replication_role');
		await runner.release();
	}
	try {
		const search = oracle.get('search')!;
		const input = { query: 'violet' };
		expect(search.validate(input)).toBe(true);
		await expect(search.execute(input, null)).rejects.toThrow();
		const results = await Promise.all([
			request('search', input), request('owned', { sinceId: descriptionMatch, untilId: wildcardControl }, 'alice'),
			request('featured', {}), request('my-favorites', {}, 'bob'),
		]);
		await expect(oracle.get('my-favorites')!.execute({}, { id: 'bob' })).rejects.toThrow();
		for (const result of results) {
			expect(result.status).toBe(500);
			expect(await result.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
		}
	} finally {
		await resources.dataSource.getRepository(MiChannel).update(nameMatch, { bannerId: 'banner' });
		await resources.dataSource.getRepository(MiChannelFavorite).delete('dangling');
	}
});

test('featured returns an empty list when all last-note timestamps are absent', async () => {
	await resources.dataSource.getRepository(MiChannel).createQueryBuilder().update().set({ lastNotedAt: null }).execute();
	expect(await (await request('featured', {})).json()).toEqual([]);
	expect(await oracle.get('featured')!.execute({}, null)).toEqual([]);
});

test('HTTP search loads compact materials once per table for a 100-channel page', async () => {
	const manager = resources.dataSource.manager;
	const rows = Array.from({ length: 100 }, (_, index) => ({
		id: ids.newId(at(200 + index)),
		name: 'Catalog batch test',
		userId: 'alice',
		bannerId: index % 4 === 1 ? null : index % 2 === 0 ? 'banner' : 'batchbanner',
		pinnedNoteIds: index % 3 === 0 ? ['missingpin', 'existingpin'] : [],
	}));
	await manager.getRepository(MiMeta).upsert({ id: 'x' }, ['id']);
	await manager.getRepository(MiDriveFile).insert({
		id: 'batchbanner', userId: 'alice', isLink: true, storedInternal: false, name: 'batch.png',
		type: 'image/png', url: 'https://files.test/batch.png', md5: 'batch', size: 10,
	});
	await manager.getRepository(MiChannel).insert(rows);
	await manager.getRepository(MiChannelFollowing).insert({ id: 'batch-follow', followerId: 'alice', followeeId: rows[99].id });
	await manager.getRepository(MiChannelFavorite).insert({ id: 'batch-favorite', userId: 'alice', channelId: rows[98].id });
	await manager.getRepository(MiChannelMuting).insert([
		{ id: 'batch-mute', userId: 'alice', channelId: rows[97].id, expiresAt: last(-1) },
		{ id: 'batch-mute-other', userId: 'bob', channelId: rows[98].id },
	]);

	const queries = vi.spyOn(resources.dataSource.logger, 'logQuery');
	const tables = ['channel_following', 'channel_favorite', 'channel_muting', 'drive_file', 'note'];
	const count = (table: string) => queries.mock.calls.filter(([sql]) => sql.includes('FROM "' + table + '"')).length;
	const counts = () => Object.fromEntries(tables.map(table => [table, count(table)]));

	try {
		const empty = await request('search', { query: 'absent' }, 'alice');
		expect(empty.status).toBe(200);
		expect(await empty.json()).toEqual([]);
		expect(counts()).toEqual(Object.fromEntries(tables.map(table => [table, 0])));
		const expected = Object.fromEntries(tables.map(table => [table, 1]));
		queries.mockClear();

		const query = 'Catalog batch test';
		const single = await request('search', { query, limit: 1 }, 'alice');
		expect(single.status).toBe(200);
		const singleBody = await single.json();
		expect(counts()).toEqual(expected);

		queries.mockClear();
		const hundred = await request('search', { query, limit: 100 }, 'alice');
		expect(hundred.status).toBe(200);
		const body = await hundred.json() as { id: string }[];
		expect(body.map(row => row.id)).toEqual(rows.map(row => row.id).reverse());
		expect(body.slice(0, 1)).toEqual(singleBody);
		expect(body.slice(0, 3)).toMatchObject([
			{ bannerUrl: 'https://files.test/batch.png', pinnedNoteIds: ['missingpin', 'existingpin'], isFollowing: true, isFavorited: false, isMuting: false },
			{ bannerUrl: 'https://files.test/banner.png', isFollowing: false, isFavorited: true, isMuting: false },
			{ bannerUrl: null, isFollowing: false, isFavorited: false, isMuting: true },
		]);
		expect(counts()).toEqual(expected);
		// Normal application activity may also read Meta while the request is running.
		expect(count('meta')).toBeLessThanOrEqual(3);

		queries.mockClear();
		const guest = await request('search', { query, limit: 100 });
		expect(guest.status).toBe(200);
		expect(await guest.json()).toHaveLength(100);
		expect(counts()).toEqual({ ...expected, channel_following: 0, channel_favorite: 0, channel_muting: 0 });
	} finally {
		queries.mockRestore();
	}
});
