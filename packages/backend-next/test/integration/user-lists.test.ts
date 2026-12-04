/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiAccessToken, MiMeta, MiRole, MiRoleAssignment, MiUser, MiUserList, MiUserListMembership } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { createUserListStore } from '../../src/platform/database/user-lists.js';
import corpus from '../../../../docs/superpowers/compatibility/user-lists/corpus.json' with { type: 'json' };
import observations from '../../../../docs/superpowers/compatibility/user-lists/observations.json' with { type: 'json' };
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let server: Server;
let url: string;
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('user-lists-test', () => {}));
	await resources.dataSource.getRepository(MiMeta).insert({ id: 'singleton' });
	await resources.dataSource.getRepository(MiUser).insert([
		{ id: 'alice', username: 'alice', usernameLower: 'alice', token: 'alicetoken123456' },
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
	if (item.fail) {
		continue;
	}
	test(`normal HTTP and PG match fixed source: ${item.id}`, async () => {
		const lists = resources.dataSource.getRepository(MiUserList);
		await lists.createQueryBuilder().delete().execute();
		const meta = await resources.dataSource.getRepository(MiMeta).findOneByOrFail({});
		await resources.dataSource.getRepository(MiMeta).update(meta.id, { policies: { ...meta.policies, userListLimit: item.limit ?? 10 } as never });
		if (item.rows.length) {
			await lists.insert(item.rows);
		}
		if (item.memberships?.length) {
			await resources.dataSource.getRepository(MiUserListMembership).insert(item.memberships.map((row, index) => ({ ...row, id: `member${index}`, userListUserId: 'alice' })));
		}
		const response = await request(item.operation, item.input);
		let createdId: string | undefined;
		if (observation.error) {
			expect(response.status).toBe(observation.error.code ? 400 : 500);
			const body = await response.json();
			expect(body.error).toMatchObject(observation.error.code ? observation.error : { code: 'INTERNAL_ERROR' });
		} else if (item.operation === 'delete') {
			expect(response.status).toBe(204);
			expect(await response.text()).toBe('');
		} else {
			expect(response.status).toBe(200);
			const result = await response.json();
			if (item.operation === 'create') {
				createdId = result.id;
				expect(Date.parse(result.createdAt)).toBeGreaterThan(Date.now() - 30000);
				result.id = corpus.newId;
				result.createdAt = '2000-01-01T00:00:00.002Z';
			}
			expect(result).toEqual(observation.result);
		}
		const rows = await lists.find({ select: { id: true, userId: true, name: true, isPublic: true } });
		for (const row of rows) {
			if (row.id === createdId) {
				row.id = corpus.newId;
			}
		}
		expect(rows.sort((a, b) => a.id.localeCompare(b.id))).toEqual([...observation.rows].sort((a, b) => a.id.localeCompare(b.id)));
		expect(await resources.dataSource.getRepository(MiUserListMembership).find({ select: { userListId: true, userId: true } })).toEqual(observation.memberships);
	});
}

test('credential, scope, suspension and moved checks run before input; only create prohibits moved actors', async () => {
	for (const operation of ['create', 'update', 'delete']) {
		for (const [token, code] of [[null, 'CREDENTIAL_REQUIRED'], ['invalidtoken', 'AUTHENTICATION_FAILED'], ['accountreadaccesstoken', 'PERMISSION_DENIED']] as const) {
			expect((await (await request(operation, {}, token)).json()).error.code).toBe(code);
		}
	}
	await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: true, movedToUri: 'https://elsewhere.test/actor' });
	try {
		expect((await (await request('create', {}, 'accountreadaccesstoken')).json()).error.code).toBe('YOUR_ACCOUNT_SUSPENDED');
		await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false });
		const moved = await request('create', {}, 'accountreadaccesstoken');
		expect(moved.status).toBe(403);
		expect((await moved.json()).error).toMatchObject({ code: 'YOUR_ACCOUNT_MOVED', id: '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31' });
		for (const operation of ['update', 'delete']) {
			expect((await (await request(operation, { listId: 'unknown' })).json()).error.code).toBe('NO_SUCH_LIST');
		}
	} finally {
		await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false, movedToUri: null });
	}
	expect((await request('create', { name: 'scoped list' }, 'accountwriteaccesstoken')).status).toBe(200);
});

test('assigned Role userListLimit is evaluated for creation', async () => {
	const lists = resources.dataSource.getRepository(MiUserList);
	await lists.delete({ userId: 'alice' });
	await resources.dataSource.getRepository(MiRole).insert({ id: 'listrole', name: 'no lists', description: '', updatedAt: new Date(), lastUsedAt: new Date(), policies: { userListLimit: { useDefault: false, priority: 1, value: 0 } } as never });
	await resources.dataSource.getRepository(MiRoleAssignment).insert({ id: 'listassignment', userId: 'alice', roleId: 'listrole' });
	try {
		expect((await (await request('create', { name: 'blocked' })).json()).error.code).toBe('TOO_MANY_USERLISTS');
		expect(await lists.countBy({ userId: 'alice' })).toBe(0);
	} finally {
		await resources.dataSource.getRepository(MiRole).delete('listrole');
	}
});

test('empty TypeORM update and unavailable write table fail without modifying the list', async () => {
	const lists = resources.dataSource.getRepository(MiUserList);
	await lists.insert({ id: 'failurelist', userId: 'alice', name: 'before' });
	await expect(createUserListStore(resources.dataSource.manager).update('failurelist', {})).rejects.toThrow('update values are not defined');
	await resources.dataSource.query('ALTER TABLE user_list RENAME TO user_list_unavailable');
	try {
		for (const operation of ['create', 'update', 'delete']) {
			const response = await request(operation, { listId: 'failurelist', name: 'after' });
			expect(response.status).toBe(500);
			expect((await response.json()).error.code).toBe('INTERNAL_ERROR');
		}
	} finally {
		await resources.dataSource.query('ALTER TABLE user_list_unavailable RENAME TO user_list');
	}
	expect(await lists.findOneByOrFail({ id: 'failurelist' })).toMatchObject({ name: 'before', isPublic: false });
});
