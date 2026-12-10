/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { MiAccessToken, MiApp, MiMeta, MiModerationLog, MiRole, MiRoleAssignment, MiUser } from 'backend-upstream/entities';
import { listenHttp, closeHttp } from '../../src/processes/http.js';
import { createRoleHttpApp } from '../../src/composition/role-http.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { createAttemptEvaluation } from '../../src/modules/role/public.js';
import { evaluationReader } from '../helpers/role-evaluation.js';
import { createTestDatabase } from '../helpers/database.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let local: Awaited<ReturnType<typeof connectResources>>;
let remote: Awaited<ReturnType<typeof connectResources>>;
let seeded: Awaited<ReturnType<typeof seedRoleHttp>>;
let server: Server;
let origin: string;
let assignmentId: string;
const request = (input: object, actor = 'root') => fetch(`${origin}/api/admin/roles/unassign`, {
	method: 'POST', headers: { 'Content-Type': 'application/json' },
	body: JSON.stringify({ ...input, ...(actor === 'guest' ? {} : { i: seeded.actors[actor].token }) }),
});
const body = () => ({ roleId: seeded.roleId, userId: seeded.actors.ordinary.id });
const policies = async (resources = local) => {
	const evaluation = createAttemptEvaluation(Date.now());
	try {
		const session = evaluation.openSession(evaluationReader(resources.dataSource, resources.roleMaterials), 1024);
		return { policies: await session.getEffectivePolicies(seeded.actors.ordinary.id), privileges: await session.getPrivileges(seeded.actors.ordinary.id) };
	} finally {
		evaluation.close();
	}
};
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	local = await connectResources(database.config, createLogger('test', () => {}));
	remote = await connectResources(database.config, createLogger('test', () => {}));
	server = await listenHttp(createRoleHttpApp(local, database.config), { port: 0 });
	origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	await remote?.close(); await local?.close(); await database?.close();
});
beforeEach(async () => {
	await local.dataSource.query('ALTER TABLE moderation_log DROP CONSTRAINT IF EXISTS unassign_audit_failure');
	await local.dataSource.query('DROP TRIGGER IF EXISTS unassign_storage_failure ON role_assignment');
	for (const entity of [MiAccessToken, MiApp, MiRoleAssignment, MiModerationLog, MiRole, MiUser, MiMeta]) {
		await local.dataSource.getRepository(entity).deleteAll();
	}
	seeded = await seedRoleHttp(local.dataSource);
	await local.dataSource.getRepository(MiRole).update({ id: seeded.roleId }, {
		isAdministrator: true, canEditMembersByModerator: true,
		lastUsedAt: new Date(0),
	});
	await local.dataSource.query('UPDATE role SET policies = $1 WHERE id = $2', [JSON.stringify({ canInvite: { useDefault: false, priority: 1, value: true } }), seeded.roleId]);
	await local.dataSource.query('UPDATE meta SET policies = $1', [JSON.stringify({ canInvite: false })]);
	assignmentId = seeded.codec.newId(Date.now());
	await local.dataSource.getRepository(MiRoleAssignment).insert({ id: assignmentId, ...body() });
	for (const resources of [local, remote]) {
		resources.roleMaterials.changes.invalidateLocal({ kind: 'role-definitions-changed', roleId: seeded.roleId });
	}
});

test('unassign persists exact actor/info, last use and removes warm local/remote privilege and policy', async () => {
	expect((await policies()).policies.canInvite).toBe(true);
	expect((await policies(remote)).privileges.isAdministrator).toBe(true);
	const response = await request(body());
	expect(response.status).toBe(204);
	expect(await response.text()).toBe('');
	expect(await local.dataSource.getRepository(MiRoleAssignment).countBy({ id: assignmentId })).toBe(0);
	expect((await local.dataSource.getRepository(MiRole).findOneByOrFail({ id: seeded.roleId })).lastUsedAt.getTime()).toBeGreaterThan(0);
	const audits = await local.dataSource.getRepository(MiModerationLog).find();
	expect(audits.map(({ userId, type, info }) => ({ userId, type, info }))).toEqual([{ userId: seeded.actors.root.id, type: 'unassignRole', info: {
		roleId: seeded.roleId, roleName: 'target', userId: seeded.actors.ordinary.id, userUsername: 'ordinary', userHost: null,
	} }]);
	expect((await policies()).policies.canInvite).toBe(false);
	await vi.waitFor(async () => expect((await policies(remote)).privileges.isAdministrator).toBe(false));
});

test.each([
	['root', 204], ['administrator', 204], ['moderator', 204], ['ordinary', 403],
	['suspended', 403], ['expired', 403], ['guest', 401], ['invalid', 401], ['readScope', 403], ['writeScope', 204],
])('%s has pinned endpoint access', async (actor, status) => {
	if (actor === 'ordinary') {
		await local.dataSource.getRepository(MiRoleAssignment).delete({ id: assignmentId });
	}
	const response = await request(body(), String(actor));
	expect(response.status).toBe(status);
	expect(await local.dataSource.getRepository(MiModerationLog).count()).toBe(status === 204 ? 1 : 0);
});

test('moderators need member editing permission, administrators bypass it', async () => {
	await local.dataSource.getRepository(MiRole).update({ id: seeded.roleId }, { canEditMembersByModerator: false });
	const response = await request(body(), 'moderator');
	expect(response.status).toBe(400);
	expect(await response.json()).toHaveProperty('error.id', '24636eee-e8c1-493e-94b2-e16ad401e262');
	expect((await request(body(), 'administrator')).status).toBe(204);
});

test.each([
	[{ roleId: 'missing' }, '6e519036-a70d-4c76-b679-bc8fb18194e2'],
	[{ userId: 'missing' }, '2b730f78-1179-461b-88ad-d24c9af1a5ce'],
])('missing target rejects without audit: %j', async (overrides, id) => {
	const response = await request({ ...body(), ...overrides });
	expect(response.status).toBe(400);
	expect(await response.json()).toHaveProperty('error.id', id);
	expect(await local.dataSource.getRepository(MiModerationLog).count()).toBe(0);
	expect(await local.dataSource.getRepository(MiRoleAssignment).countBy({ id: assignmentId })).toBe(1);
});

test('expired assignment cleanup commits but returns source INTERNAL_ERROR without audit or last-use update', async () => {
	await local.dataSource.getRepository(MiRoleAssignment).update({ id: assignmentId }, { expiresAt: new Date(0) });
	const response = await request(body());
	expect(response.status).toBe(500);
	expect(await response.json()).toHaveProperty('error.code', 'INTERNAL_ERROR');
	expect(await local.dataSource.getRepository(MiRoleAssignment).countBy({ id: assignmentId })).toBe(0);
	expect(await local.dataSource.getRepository(MiModerationLog).count()).toBe(0);
	expect((await local.dataSource.getRepository(MiRole).findOneByOrFail({ id: seeded.roleId })).lastUsedAt.getTime()).toBe(0);
	expect((await request(body())).status).toBe(500);
});

test('audit failure rolls back assignment deletion and last use', async () => {
	await local.dataSource.query('ALTER TABLE moderation_log ADD CONSTRAINT unassign_audit_failure CHECK (type <> \'unassignRole\')');
	expect((await request(body())).status).toBe(500);
	expect(await local.dataSource.getRepository(MiRoleAssignment).countBy({ id: assignmentId })).toBe(1);
	expect((await local.dataSource.getRepository(MiRole).findOneByOrFail({ id: seeded.roleId })).lastUsedAt.getTime()).toBe(0);
	expect(await local.dataSource.getRepository(MiModerationLog).count()).toBe(0);
});

test('storage failure leaves assignment and no audit', async () => {
	await local.dataSource.query('CREATE OR REPLACE FUNCTION reject_unassign() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION \'injected delete failure\'; END $$');
	await local.dataSource.query('CREATE TRIGGER unassign_storage_failure BEFORE DELETE ON role_assignment FOR EACH ROW EXECUTE FUNCTION reject_unassign()');
	expect((await request(body())).status).toBe(500);
	expect(await local.dataSource.getRepository(MiRoleAssignment).countBy({ id: assignmentId })).toBe(1);
	expect(await local.dataSource.getRepository(MiModerationLog).count()).toBe(0);
});

test('concurrent unassign succeeds once and records one audit', async () => {
	const responses = await Promise.all([request(body()), request(body())]);
	expect(responses.map(response => response.status).sort()).toEqual([204, 500]);
	expect(await local.dataSource.getRepository(MiModerationLog).count()).toBe(1);
});

test('post-commit event failure preserves success and immediate local cache refresh', async () => {
	expect((await policies()).privileges.isAdministrator).toBe(true);
	const publish = vi.spyOn(local, 'publishInternalEvent').mockRejectedValue(new Error('offline'));
	try {
		expect((await request(body())).status).toBe(204);
		expect((await policies()).privileges.isAdministrator).toBe(false);
		expect(await local.dataSource.getRepository(MiModerationLog).count()).toBe(1);
	} finally {
		publish.mockRestore();
	}
});

test('ordinary caller rejection precedes malformed input; revoked target loses next API access', async () => {
	expect((await request(body())).status).toBe(204);
	const malformed = await request({ roleId: '!', userId: null }, 'ordinary');
	expect(malformed.status).toBe(403);
	expect(await malformed.json()).toHaveProperty('error.code', 'ROLE_PERMISSION_DENIED');
	expect(await local.dataSource.getRepository(MiModerationLog).count()).toBe(1);
});
