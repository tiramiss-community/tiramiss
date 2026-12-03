/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { MiAccessToken, MiApp, MiMeta, MiModerationLog, MiRole, MiRoleAssignment, MiUser } from 'backend-upstream/entities';
import { listenHttp, closeHttp } from '../../src/processes/http.js';
import type { Server } from 'node:http';
import { openInternalEvents } from '../../src/platform/internal-events.js';
import { createRoleHttpApp } from '../../src/composition/role-http.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { createAttemptEvaluation } from '../../src/modules/role/public.js';
import { evaluationReader } from '../helpers/role-evaluation.js';
import { createTestDatabase } from '../helpers/database.js';
import { seedRoleHttp } from '../helpers/role-http.js';

const input = {
	name: 'created', description: '', color: null, iconUrl: null, target: 'conditional',
	condFormula: { type: 'isLocal' }, isPublic: true, isModerator: false, isAdministrator: false,
	asBadge: false, canEditMembersByModerator: false, displayOrder: 1, policies: { canInvite: { useDefault: false, priority: 1, value: true }, unknown: null },
};
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let local: Awaited<ReturnType<typeof connectResources>>;
let remote: Awaited<ReturnType<typeof connectResources>>;
let seeded: Awaited<ReturnType<typeof seedRoleHttp>>;
let receiver: Awaited<ReturnType<typeof openInternalEvents>>;
let server: Server;
let origin: string;
const events: { type: string; body: Record<string, unknown> }[] = [];
const request = (operation: string, body: object = {}, actor = 'root') => fetch(`${origin}/api/admin/roles/${operation}`, {
	method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, ...(actor === 'guest' ? {} : { i: seeded.actors[actor].token }) }),
});
const effective = async (resources = remote) => {
	const evaluation = createAttemptEvaluation(Date.now());
	try {
		return await evaluation.openSession(evaluationReader(resources.dataSource, resources.roleMaterials), 1024).getEffectivePolicies(seeded.actors.ordinary.id);
	} finally {
		evaluation.close();
	}
};
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	local = await connectResources(database.config, createLogger('test', () => {}));
	remote = await connectResources(database.config, createLogger('test', () => {}));
	receiver = await openInternalEvents({ subscriberConfig: database.config.redisForPubsub, url: database.config.url, onError: () => {} });
	receiver.register({ onInternal: event => {
 events.push(event); 
} });
	server = await listenHttp(createRoleHttpApp(local, database.config), { port: 0 });
	origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	await receiver?.close();
	await remote?.close();
	await local?.close();
	await database?.close();
});
beforeEach(async () => {
	await local.dataSource.query('ALTER TABLE moderation_log DROP CONSTRAINT IF EXISTS role_crud_audit_failure');
	for (const entity of [MiAccessToken, MiApp, MiRoleAssignment, MiModerationLog, MiRole, MiUser, MiMeta]) {
		await local.dataSource.getRepository(entity).deleteAll();
	}
	seeded = await seedRoleHttp(local.dataSource);
	await local.dataSource.query('UPDATE meta SET policies = $1', [JSON.stringify({ canInvite: false })]);
	for (const resources of [local, remote]) {
		resources.roleMaterials.changes.invalidateLocal({ kind: 'role-definitions-changed', roleId: seeded.roleId });
	}
	events.length = 0;
});

test('create, admin list and delete preserve row/audit snapshots, publish events and refresh warm local/remote policies', async () => {
	expect((await effective()).canInvite).toBe(false);
	expect((await effective(local)).canInvite).toBe(false);
	const response = await request('create', input);
	expect(response.status).toBe(200);
	const created = await response.json();
	expect(created).toMatchObject({ ...input, isExplorable: false, preserveAssignmentOnMoveAccount: false, usersCount: 0 });
	const stored = await local.dataSource.getRepository(MiRole).findOneByOrFail({ id: created.id });
	expect(stored.updatedAt).toEqual(stored.lastUsedAt);
	const logs = await local.dataSource.getRepository(MiModerationLog).findBy({ type: 'createRole' });
	expect(logs).toMatchObject([{ userId: seeded.actors.root.id, info: { roleId: stored.id, role: JSON.parse(JSON.stringify(stored)) } }]);
	await vi.waitFor(() => expect(events).toContainEqual({ type: 'roleCreated', body: JSON.parse(JSON.stringify(stored)) }));
	await vi.waitFor(async () => expect((await effective()).canInvite).toBe(true));
	expect((await effective(local)).canInvite).toBe(true);
	const list = await request('list', {}, 'moderator');
	expect(list.status).toBe(200);
	expect((await list.json())[0]).toEqual(created);
	await local.dataSource.getRepository(MiRoleAssignment).insert({ id: seeded.codec.newId(Date.now()), userId: seeded.actors.ordinary.id, roleId: stored.id });
	const deletion = await request('delete', { roleId: stored.id });
	expect(deletion.status).toBe(204);
	expect(await local.dataSource.getRepository(MiRole).findOneBy({ id: stored.id })).toBeNull();
	expect(await local.dataSource.getRepository(MiRoleAssignment).countBy({ roleId: stored.id })).toBe(0);
	expect(await local.dataSource.getRepository(MiModerationLog).findBy({ type: 'deleteRole' })).toMatchObject([{ info: { roleId: stored.id, role: JSON.parse(JSON.stringify(stored)) } }]);
	await vi.waitFor(() => expect(events).toContainEqual({ type: 'roleDeleted', body: JSON.parse(JSON.stringify(stored)) }));
	await vi.waitFor(async () => expect((await effective()).canInvite).toBe(false));
	expect((await effective(local)).canInvite).toBe(false);
});

test.each([
	['root', 200, 200, 204], ['administrator', 200, 200, 204], ['moderator', 403, 200, 403],
	['ordinary', 403, 403, 403], ['suspended', 403, 403, 403], ['expired', 403, 403, 403],
	['guest', 401, 401, 401], ['invalid', 401, 401, 401], ['readScope', 403, 200, 403], ['writeScope', 200, 403, 204],
] as const)('%s has pinned create/list/delete access', async (actor, create, list, remove) => {
	expect((await request('create', input, actor)).status).toBe(create);
	expect((await request('list', {}, actor)).status).toBe(list);
	expect((await request('delete', { roleId: seeded.roleId }, actor)).status).toBe(remove);
});

test.each(['create', 'delete'])('%s audit failure rolls back the role and publishes no change', async operation => {
	const before = await local.dataSource.getRepository(MiRole).find({ order: { id: 'ASC' } });
	await local.dataSource.query("ALTER TABLE moderation_log ADD CONSTRAINT role_crud_audit_failure CHECK (type NOT IN ('createRole','deleteRole'))");
	expect((await request(operation, operation === 'create' ? input : { roleId: seeded.roleId })).status).toBe(500);
	expect(await local.dataSource.getRepository(MiRole).find({ order: { id: 'ASC' } })).toEqual(before);
	expect(await local.dataSource.getRepository(MiModerationLog).count()).toBe(0);
	expect(events).toEqual([]);
});

test('unknown role and invalid definition reject before storing anything', async () => {
	const missing = await request('delete', { roleId: 'missing' });
	expect(missing.status).toBe(400);
	expect(await missing.json()).toHaveProperty('error.id', 'de0d6ecd-8e0a-4253-88ff-74bc89ae3d45');
	for (const invalid of [{}, { ...input, name: null }, { ...input, target: 'other' }, { ...input, policies: [] }, { ...input, condFormula: null }]) {
		expect((await request('create', invalid)).status).toBe(400);
	}
	expect(await local.dataSource.getRepository(MiModerationLog).count()).toBe(0);
});

test('notification failure after commit keeps successful create/delete and their audits', async () => {
	const publish = vi.spyOn(local, 'publishInternalEvent').mockRejectedValue(new Error('pubsub offline'));
	try {
		const response = await request('create', input);
		expect(response.status).toBe(200);
		const { id } = await response.json();
		expect((await request('delete', { roleId: id })).status).toBe(204);
		expect(await local.dataSource.getRepository(MiModerationLog).count()).toBe(2);
	} finally {
		publish.mockRestore();
	}
});

test('admin list includes private/unexplorable roles, orders by last use and counts only unexpired assignments', async () => {
	await local.dataSource.getRepository(MiRole).update({ id: seeded.roleId }, { isPublic: false, isExplorable: false, lastUsedAt: new Date(Date.now() + 60000) });
	for (const [i, expiresAt] of [null, new Date(0), new Date(Date.now() + 60000)].entries()) {
		await local.dataSource.getRepository(MiRoleAssignment).insert({ id: seeded.codec.newId(Date.now() + i), roleId: seeded.roleId, userId: seeded.actors[['root', 'ordinary', 'moderator'][i]].id, expiresAt });
	}
	const response = await request('list', {}, 'moderator');
	expect(response.status).toBe(200);
	const rows = await response.json();
	expect(rows).toHaveLength(5);
	expect(rows[0]).toMatchObject({ id: seeded.roleId, isPublic: false, isExplorable: false, usersCount: 2 });
});

test.each([{ ...input, displayOrder: 1.5 }, { ...input, name: 'x'.repeat(257) }])('storage rejects %j without audit or notifications', async value => {
	const count = await local.dataSource.getRepository(MiRole).count();
	expect((await request('create', value)).status).toBe(500);
	expect(await local.dataSource.getRepository(MiRole).count()).toBe(count);
	expect(await local.dataSource.getRepository(MiModerationLog).count()).toBe(0);
	expect(events).toEqual([]);
});

test.each(['moderator', 'ordinary', 'suspended', 'readScope'])('%s authorization precedes create/delete validation', async actor => {
	for (const operation of ['create', 'delete']) {
		const response = await request(operation, { name: null, roleId: '!' }, actor);
		expect(response.status).toBe(403);
		expect((await response.json()).error.code).not.toBe('INVALID_PARAM');
	}
});
