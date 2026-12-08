/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiAccessToken, MiMeta, MiUserListFavorite, MiUser, MiUserList, MiUserListMembership } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { loadPinnedListFavorite } from '../helpers/user-list-favorite-source.js';
import { createTestDatabase } from '../helpers/database.js';
import { assertSchemaMatches } from '../../src/platform/database/check-schema.js';
import { assertMigrationsApplied } from '../../src/platform/database/check-migrations.js';
import corpus from '../../../../docs/superpowers/compatibility/user-list-browse/corpus.json' with { type: 'json' };
import observations from '../../../../docs/superpowers/compatibility/user-list-browse/observations.json' with { type: 'json' };
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let server: Server;
let url: string;
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('user-list-browse-test', () => {}));
	await resources.dataSource.getRepository(MiMeta).insert({ id: 'singleton' });
	await resources.dataSource.getRepository(MiUser).insert([
		{ id: 'alice', username: 'alice', usernameLower: 'alice', token: 'alicetoken123456' },
		{ id: 'remote', username: 'remote', usernameLower: 'remote', host: 'elsewhere.test' },
		{ id: 'bob', username: 'bob', usernameLower: 'bob', token: 'bobtoken12345678' },
	]);
	await resources.dataSource.getRepository(MiAccessToken).insert([
		{ id: 'scoped', userId: 'alice', token: 'accountwriteaccesstoken', hash: 'accountwriteaccesstoken', permission: ['write:account'] },
		{ id: 'denied', userId: 'alice', token: 'accountreadaccesstoken', hash: 'accountreadaccesstoken', permission: ['read:account'] },
	]);
	server = await listenHttp(createBackendHttpApp(resources, database.config), { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	await resources?.close();
	await database?.close();
});

async function request(operation: string, input: object, token: string | null = 'alicetoken123456') {
	return fetch(`${url}/api/users/lists/${operation}`, {
		method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: token, ...input }),
	});
}

for (const observation of observations.cases) {
	const item = corpus.cases.find(item => item.id === observation.id)!;
	test(`normal HTTP/PG matches fixed list source: ${item.id}`, async () => {
		await resources.dataSource.getRepository(MiUserList).createQueryBuilder().delete().execute();
		await resources.dataSource.getRepository(MiUserList).insert(item.rows);
		await resources.dataSource.getRepository(MiUserListFavorite).insert(item.favorites);
		await resources.dataSource.getRepository(MiUserListMembership).insert(item.memberships.map((row, index) => ({ ...row, id: `member${index}`, userListUserId: 'alice' })));
		const token = item.actor === null ? null : item.actor === 'alice' ? 'alicetoken123456' : 'bobtoken12345678';
		const response = await request(item.operation, item.input, token);
		if (observation.error) {
			expect(response.status).toBe(400);
			expect((await response.json()).error).toMatchObject(observation.error);
		} else if ('result' in observation) {
			expect(response.status, await response.clone().text()).toBe(200);
			expect(await response.json()).toEqual(observation.result);
		} else {
			expect(response.status).toBe(204);
			expect(await response.text()).toBe('');
		}
		const actual = await resources.dataSource.getRepository(MiUserListFavorite).find({ select: { id: true, userListId: true, userId: true } });
		for (const favorite of actual) {
			if (!item.favorites.some(row => row.id === favorite.id)) {
				favorite.id = corpus.newId;
			}
		}
		expect(actual).toEqual(observation.favorites);
		expect(await resources.dataSource.getRepository(MiUserList).find({ select: { id: true, userId: true, name: true, isPublic: true } })).toEqual(item.rows);
	});
}

test('read scopes apply to optional credentials; favorites require credentials and write scope before input', async () => {
	for (const operation of ['show', 'list']) {
		expect((await (await request(operation, {}, 'accountwriteaccesstoken')).json()).error.code).toBe('PERMISSION_DENIED');
		expect((await (await request(operation, {}, 'invalidtoken')).json()).error.code).toBe('AUTHENTICATION_FAILED');
	}
	expect((await request('list', {}, 'accountreadaccesstoken')).status).toBe(200);
	for (const operation of ['favorite', 'unfavorite']) {
		for (const [token, code] of [[null, 'CREDENTIAL_REQUIRED'], ['invalidtoken', 'AUTHENTICATION_FAILED'], ['accountreadaccesstoken', 'PERMISSION_DENIED']] as const) {
			expect((await (await request(operation, {}, token)).json()).error.code).toBe(code);
		}
	}
	await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: true, movedToUri: 'https://other.test/alice' });
	try {
		for (const operation of ['favorite', 'unfavorite']) {
			expect((await (await request(operation, {}, 'accountreadaccesstoken')).json()).error.code).toBe('YOUR_ACCOUNT_SUSPENDED');
		}
		expect((await request('list', {}, 'accountreadaccesstoken')).status).toBe(200);
		await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false });
		expect((await (await request('favorite', { listId: 'missing' })).json()).error.code).toBe('NO_SUCH_USER_LIST');
	} finally {
		await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false, movedToUri: null });
	}
});

test('public changes preserve favorites, private lists refuse unfavorite, deleting cascades favorites', async () => {
	await resources.dataSource.getRepository(MiUserList).insert({ id: 'lifecyclist', userId: 'alice', name: 'life', isPublic: true });
	expect((await request('favorite', { listId: 'lifecyclist' }, 'accountwriteaccesstoken')).status).toBe(204);
	expect(await (await request('show', { listId: 'lifecyclist', forPublic: true })).json()).toMatchObject({ likedCount: 1, isLiked: true });
	expect((await request('update', { listId: 'lifecyclist', isPublic: false })).status).toBe(200);
	expect((await (await request('unfavorite', { listId: 'lifecyclist' })).json()).error.code).toBe('NO_SUCH_USER_LIST');
	expect(await resources.dataSource.getRepository(MiUserListFavorite).countBy({ userListId: 'lifecyclist' })).toBe(1);
	expect((await request('update', { listId: 'lifecyclist', isPublic: true })).status).toBe(200);
	expect(await (await request('show', { listId: 'lifecyclist', forPublic: true }, null)).json()).toMatchObject({ likedCount: 1, isLiked: false });
	expect((await request('delete', { listId: 'lifecyclist' })).status).toBe(204);
	expect(await resources.dataSource.getRepository(MiUserListFavorite).countBy({ userListId: 'lifecyclist' })).toBe(0);
	expect((await (await request('show', { listId: 'lifecyclist', forPublic: true }, null)).json()).error.code).toBe('NO_SUCH_LIST');
});

test('favorite persistence failures are HTTP500 and leave saved state unchanged', async () => {
	await resources.dataSource.getRepository(MiUserList).insert({ id: 'failurelist', userId: 'alice', name: 'failure', isPublic: true });
	await resources.dataSource.query('ALTER TABLE user_list_favorite RENAME TO user_list_favorite_unavailable');
	try {
		for (const operation of ['favorite', 'unfavorite', 'show']) {
			const response = await request(operation, { listId: 'failurelist', forPublic: true });
			expect(response.status).toBe(500);
			expect((await response.json()).error.code).toBe('INTERNAL_ERROR');
		}
	} finally {
		await resources.dataSource.query('ALTER TABLE user_list_favorite_unavailable RENAME TO user_list_favorite');
	}
	expect(await resources.dataSource.getRepository(MiUserListFavorite).countBy({ userListId: 'failurelist' })).toBe(0);
});

test.each(['favorite', 'unfavorite'] as const)('%s write failure returns HTTP500 after a successful lookup and preserves rows', async operation => {
	const lists = resources.dataSource.getRepository(MiUserList);
	const favorites = resources.dataSource.getRepository(MiUserListFavorite);
	const listId = `reject${operation}`;
	await lists.insert({ id: listId, userId: 'alice', name: 'reject write', isPublic: true });
	if (operation === 'unfavorite') {
		await favorites.insert({ id: 'rejectexisting', userId: 'alice', userListId: listId });
	}
	const before = await favorites.findBy({ userListId: listId });
	await resources.dataSource.query("CREATE FUNCTION reject_list_favorite_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected favorite write failure'; END $$");
	await resources.dataSource.query(`CREATE TRIGGER reject_list_favorite_write BEFORE ${operation === 'favorite' ? 'INSERT' : 'DELETE'} ON user_list_favorite FOR EACH ROW EXECUTE FUNCTION reject_list_favorite_write()`);
	try {
		expect(await (await request('show', { listId, forPublic: true })).json()).toMatchObject({ likedCount: before.length, isLiked: operation === 'unfavorite' });
		const response = await request(operation, { listId });
		expect(response.status).toBe(500);
		expect((await response.json()).error.code).toBe('INTERNAL_ERROR');
		expect(await favorites.findBy({ userListId: listId })).toEqual(before);
	} finally {
		await resources.dataSource.query('DROP TRIGGER reject_list_favorite_write ON user_list_favorite');
		await resources.dataSource.query('DROP FUNCTION reject_list_favorite_write()');
	}
});

test.each(['source', 'http'] as const)('concurrent favorites preserve pinned check-then-insert %s outcomes', async mode => {
	const manager = resources.dataSource.manager;
	const lists = manager.getRepository(MiUserList);
	const favorites = manager.getRepository(MiUserListFavorite);
	const listId = `race${mode}`;
	await lists.insert({ id: listId, userId: 'alice', name: 'race', isPublic: true });
	const holder = resources.dataSource.createQueryRunner();
	await holder.connect();
	await holder.query('SELECT pg_advisory_lock(309, 713)');
	await manager.query('CREATE FUNCTION delay_list_favorite_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(309, 713); RETURN NEW; END $$');
	await manager.query('CREATE TRIGGER delay_list_favorite_insert BEFORE INSERT ON user_list_favorite FOR EACH ROW EXECUTE FUNCTION delay_list_favorite_insert()');
	let pending: Promise<unknown> | undefined;
	try {
		const source = loadPinnedListFavorite();
		let sequence = 0;
		const context = { userListsRepository: lists, userListFavoritesRepository: favorites, idService: { gen: () => `racefavorite${++sequence}` } };
		const start = () => mode === 'source' ? source.call(context, { listId }, { id: 'alice' }) : request('favorite', { listId });
		const results = Promise.allSettled([start(), start()]);
		pending = results;
		let waiting = 0;
		const deadline = Date.now() + 5000;
		while (waiting !== 2 && Date.now() < deadline) {
			const [row] = await manager.query("SELECT count(*)::int AS count FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database()) AND classid = 309 AND objid = 713 AND NOT granted");
			waiting = row.count;
			if (waiting !== 2) {
				await new Promise(resolve => setTimeout(resolve, 10));
			}
		}
		expect(waiting).toBe(2);
		await holder.query('SELECT pg_advisory_unlock(309, 713)');
		const outcomes = await results;
		if (mode === 'source') {
			expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1);
			const failure = outcomes.find(result => result.status === 'rejected') as PromiseRejectedResult;
			expect(failure.reason).toMatchObject({ code: '23505' });
		} else {
			const responses = outcomes.map(result => {
				expect(result.status).toBe('fulfilled');
				return (result as PromiseFulfilledResult<Response>).value;
			});
			expect(responses.map(response => response.status).sort()).toEqual([204, 500]);
			expect((await responses.find(response => response.status === 500)!.json()).error.code).toBe('INTERNAL_ERROR');
		}
		expect(await favorites.countBy({ userListId: listId, userId: 'alice' })).toBe(1);
	} finally {
		await holder.query('SELECT pg_advisory_unlock_all()');
		await pending;
		await holder.release();
		await manager.query('DROP TRIGGER delay_list_favorite_insert ON user_list_favorite');
		await manager.query('DROP FUNCTION delay_list_favorite_insert()');
	}
});

test('synchronized favorite entity and all migration histories match PostgreSQL', async () => {
	await assertMigrationsApplied(database.config.database);
	await assertSchemaMatches(database.config.database);
});
