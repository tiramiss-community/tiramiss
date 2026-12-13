/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiAccessToken, MiApp, MiFollowing, MiMeta, MiMuting, MiRole, MiRoleAssignment, MiUser, MiUserProfile } from 'backend-upstream/entities';
import { fixtureRows } from '../../../../docs/superpowers/compatibility/user-search/fixtures.mjs';
import corpus from '../../../../docs/superpowers/compatibility/user-search/corpus.json' with { type: 'json' };
import observations from '../../../../docs/superpowers/compatibility/user-search/observations.json' with { type: 'json' };
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let server: Server;
let url: string;
let rows: ReturnType<typeof fixtureRows>;
let usersBefore: MiUser[];
let profilesBefore: MiUserProfile[];

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('user-search-test', () => {}));
	const manager = resources.dataSource.manager;
	rows = fixtureRows(corpus, Date.now());
	await manager.getRepository(MiUser).insert(rows.users);
	await manager.getRepository(MiUserProfile).insert(rows.profiles);
	await manager.getRepository(MiFollowing).insert(rows.followings);
	await manager.getRepository(MiMuting).insert(rows.mutings);

	await manager.getRepository(MiMeta).insert({ id: 'singleton', rootUserId: rows.users[20].id });
	const role = {
		description: '', updatedAt: new Date(), lastUsedAt: new Date(),
		policies: () => `'{"canSearchUsers":{"useDefault":false,"priority":10,"value":false}}'::jsonb`,
	};
	await manager.getRepository(MiRole).insert([
		{ ...role, id: 'denyrole', name: 'Deny' },
		{ ...role, id: 'adminrole', name: 'Admin', isAdministrator: true },
	]);
	await manager.getRepository(MiRoleAssignment).insert([
		{ id: 'denyassignment', userId: rows.users[18].id, roleId: 'denyrole' },
		{ id: 'adminassignment', userId: rows.users[19].id, roleId: 'adminrole' },
		{ id: 'rootassignment', userId: rows.users[20].id, roleId: 'denyrole' },
	]);
	await manager.getRepository(MiApp).insert({
		id: 'unscopedapp', secret: 'search-app-fixture', name: 'Search app', description: '', permission: [],
	});
	await manager.getRepository(MiAccessToken).insert([
		{ id: 'unscoped', userId: rows.users[0].id, token: 'unscopedaccess-token-test', hash: 'unscopedaccess-hash-test', permission: [] },
		{ id: 'appaccess', userId: rows.users[0].id, appId: 'unscopedapp', token: 'search-app-token-test', hash: 'search-app-hash-test', permission: [] },
	]);

	usersBefore = await manager.getRepository(MiUser).find({ order: { id: 'ASC' } });
	profilesBefore = await manager.getRepository(MiUserProfile).find({ order: { userId: 'ASC' } });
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

function post(endpoint: string, input: object, bearer?: string) {
	return fetch(`${url}/api/${endpoint}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
		body: JSON.stringify(input),
	});
}

const credentialRequired = {
	message: 'Credential required.', code: 'CREDENTIAL_REQUIRED', id: '1384574d-a912-4b81-8601-c7b1c4085df1', kind: 'client',
};

for (const observation of observations.cases) {
	const item = corpus.cases.find(candidate => candidate.id === observation.id)!;
	if (item.metaPolicies) {
		continue;
	}
	test(`listening HTTP matches fixed-source PostgreSQL: ${observation.id}`, async () => {
		const viewer = item.viewer === null ? null : rows.users[item.viewer - 1];
		const response = await post(item.endpoint, item.input, viewer?.token ?? undefined);
		const body = await response.json();
		if (item.id === 'full-anonymous-role-gate') {
			expect(observation.error).toEqual({ phase: 'gate', status: 500, body: { message: "Cannot read properties of null (reading 'id')" } });
			expect(response.status).toBe(401);
			expect(response.headers.get('WWW-Authenticate')).toBe('Bearer realm="Misskey"');
			expect(body.error).toEqual(credentialRequired);
		} else if (observation.error) {
			expect(response.status).toBe(observation.error.status);
			expect(body.error).toMatchObject(observation.error.body);
			if (observation.error.phase === 'gate') {
				expect(body.error).toEqual(observation.error.body);
			}
		} else {
			expect(response.status).toBe(200);
			expect(body.map((user: { id: string; description?: string | null }) => ({
				id: user.id, detail: Object.hasOwn(user, 'description'),
			}))).toEqual(observation.result);
		}
	});
}

test('policy evaluation fails before the non-root administrator bypass and root still proceeds', async () => {
	const cases = corpus.cases.filter(item => item.metaPolicies !== undefined);
	const meta = resources.dataSource.getRepository(MiMeta);
	const stored = await meta.findOneByOrFail({ id: 'singleton' });
	const setPolicies = async (policies: object) => {
		await meta.createQueryBuilder().update().set({ policies: () => 'CAST(:policies AS jsonb)' })
			.where('id = :id', { id: stored.id }).setParameter('policies', JSON.stringify(policies)).execute();
	};

	try {
		for (const item of cases) {
			await setPolicies(item.metaPolicies!);
			const source = observations.cases.find(observation => observation.id === item.id)!;
			const response = await post(item.endpoint, item.input, rows.users[item.viewer! - 1].token!);
			const body = await response.json();
			if (source.error) {
				expect(source.error).toMatchObject({ phase: 'gate', status: 500, body: { message: 'v is not iterable' } });
				expect(response.status).toBe(source.error.status);
				expect(body.error).toMatchObject({ code: 'INTERNAL_ERROR', kind: 'server', info: { e: { code: 'TypeError' } } });
			} else {
				expect(response.status).toBe(200);
				expect(body).toEqual(source.result);
			}
		}
	} finally {
		await setPolicies(stored.policies);
	}
});

test('detailed results reuse the same profile and viewer relation as other UserDetailed consumers', async () => {
	const viewer = rows.users[0];
	const target = rows.users[2];
	const endpoint = 'users/search-by-username-and-host';
	const input = { username: target.username, host: target.host, detail: true };
	const [guest] = await (await post(endpoint, input)).json();
	const [signedIn] = await (await post(endpoint, input, viewer.token!)).json();
	expect(guest).toMatchObject({ id: target.id, description: 'only remote', pinnedNotes: [] });
	expect(guest).not.toHaveProperty('isFollowing');
	expect(signedIn).toMatchObject({ id: target.id, description: 'only remote', isFollowing: true });
	const [me] = await (await post('users/search', { query: 'Reader' }, viewer.token!)).json();
	expect(me).toMatchObject({ id: viewer.id, description: 'own profile' });
	expect(me).not.toHaveProperty('isFollowing');
});

test('all three public endpoint contracts accept unscoped access tokens and prefer Bearer over the body token', async () => {
	for (const [endpoint, input] of [
		['users/search', { query: 'case', detail: false }],
		['users/search-by-username-and-host', { username: 'case', detail: false }],
		['hashtags/users', { tag: 'topic', sort: '+follower', limit: 1 }],
	] as const) {
		for (const token of ['unscopedaccess-hash-test', 'search-app-hash-test']) {
			const valid = await post(endpoint, { ...input, i: 'wrong-body-token' }, token);
			expect(valid.status).toBe(200);
		}
		const invalid = await post(endpoint, { ...input, i: rows.users[0].token }, 'wrong-bearer-token');
		expect(invalid.status).toBe(401);
		expect((await invalid.json()).error.code).toBe('AUTHENTICATION_FAILED');
		expect((await fetch(`${url}/api/${endpoint}`)).status).toBe(405);
	}
});

test('anonymous user search returns the shared credential error before schema validation', async () => {
	const response = await post('users/search', {});
	expect(response.status).toBe(401);
	expect(response.headers.get('WWW-Authenticate')).toBe('Bearer realm="Misskey"');
	expect(await response.json()).toEqual({ error: credentialRequired });
});

test('role denial precedes input schema validation even for an endpoint with an optional credential', async () => {
	const denied = await post('users/search', {}, rows.users[18].token!);
	expect(denied.status).toBe(403);
	expect((await denied.json()).error.code).toBe('ROLE_PERMISSION_DENIED');
});

test('reading these routes preserves all stored account and profile data', async () => {
	const manager = resources.dataSource.manager;
	expect(await manager.getRepository(MiUser).find({ order: { id: 'ASC' } })).toEqual(usersBefore);
	expect(await manager.getRepository(MiUserProfile).find({ order: { userId: 'ASC' } })).toEqual(profilesBefore);
});
