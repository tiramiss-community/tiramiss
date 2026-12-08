/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { MiAccessToken, MiApp, MiMeta, MiModerationLog, MiRole, MiRoleAssignment, MiUser } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { createAttemptEvaluation } from '../../src/modules/role/public.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { evaluationReader } from '../helpers/role-evaluation.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import type { Server } from 'node:http';

const baseline: Record<string, unknown> = JSON.parse(readFileSync(new URL('../../../../docs/superpowers/compatibility/role/policy-defaults.json', import.meta.url), 'utf8'));
const conditions = [
	[{ type: 'and', values: [] }, true], [{ type: 'or', values: [] }, false],
	[{ type: 'not', value: { type: 'isCat' } }, true],
	[{ type: 'isLocal' }, true], [{ type: 'isRemote' }, false],
	[{ type: 'isSuspended' }, false], [{ type: 'isLocked' }, true],
	[{ type: 'isBot' }, true], [{ type: 'isCat' }, false], [{ type: 'isExplorable' }, true],
	[{ type: 'createdLessThan', sec: 10 }, false], [{ type: 'createdMoreThan', sec: 10 }, false],
	[{ type: 'followersLessThanOrEq', value: 10 }, true], [{ type: 'followersMoreThanOrEq', value: 10 }, true],
	[{ type: 'followingLessThanOrEq', value: 20 }, true], [{ type: 'followingMoreThanOrEq', value: 20 }, true],
	[{ type: 'notesLessThanOrEq', value: 30 }, true], [{ type: 'notesMoreThanOrEq', value: 30 }, true],
	[{ type: 'roleAssignedTo', roleId: 'manual' }, true],
] as const;
const policy = (value: unknown, priority = 0, useDefault = false) => ({ value, priority, useDefault });
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let local: Awaited<ReturnType<typeof connectResources>>;
let remote: Awaited<ReturnType<typeof connectResources>>;
let seeded: Awaited<ReturnType<typeof seedRoleHttp>>;
let server: Server;
let origin: string;
let at: number;

const request = (operation: string, body: object = {}, token = seeded.actors.root.token) => fetch(`${origin}/api/admin/roles/${operation}`, {
	method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: token, ...body }),
});
const open = (runtime = remote, time = at) => {
	const evaluation = createAttemptEvaluation(time);
	return { evaluation, session: evaluation.openSession(evaluationReader(runtime.dataSource, runtime.roleMaterials), 20 * 1024 * 1024 - 1) };
};

async function effective(userId = seeded.actors.ordinary.id, runtime = remote, time = at) {
	const { evaluation, session } = open(runtime, time);
	try {
		return await session.getEffectivePolicies(userId);
	} finally {
		evaluation.close();
	}
}

async function create(patch: object = {}) {
	const response = await request('create', {
		name: 'evaluation', description: '', color: null, iconUrl: null, target: 'conditional',
		condFormula: { type: 'isLocal' }, isPublic: false, isModerator: false, isAdministrator: false,
		asBadge: false, canEditMembersByModerator: false, displayOrder: 0,
		policies: { canInvite: policy(true, 2) }, ...patch,
	});
	expect(response.status).toBe(200);
	const result = await response.json();
	expect(await local.dataSource.getRepository(MiRole).findOneByOrFail({ id: result.id })).toMatchObject(patch);
	return result.id as string;
}

async function expectDefinition(roleId: string, condFormula: object | null) {
	for (const runtime of [local, remote]) {
		await vi.waitFor(async () => {
			const definition = (await runtime.roleMaterials.readRoles()).find(role => role.id === roleId);
			if (condFormula === null) {
				expect(definition).toBeUndefined();
			} else {
				expect(definition).toHaveProperty('condFormula', condFormula);
			}
		});
	}
}

async function expectPolicies(expected: object, userId = seeded.actors.ordinary.id) {
	expect(await effective(userId, local)).toMatchObject(expected);
	await vi.waitFor(async () => expect(await effective(userId)).toMatchObject(expected));
}

beforeAll(async () => {
	database = await createTestDatabase();
	database.config.url = `http://${database.config.database.database.replaceAll('_', '-')}.test`;
	await migrateDatabase(database.config.database);
	local = await connectResources(database.config, createLogger('role-416', () => {}));
	remote = await connectResources(database.config, createLogger('role-416-reader', () => {}));
	server = await listenHttp(createBackendHttpApp(local, database.config), { port: 0 });
	origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
beforeEach(async () => {
	await local.defaultRolePolicies.idle();
	for (const entity of [MiAccessToken, MiApp, MiRoleAssignment, MiModerationLog, MiRole, MiUser, MiMeta]) {
		await local.dataSource.getRepository(entity).deleteAll();
	}
	seeded = await seedRoleHttp(local.dataSource);
	at = seeded.codec.createdAtFromId(seeded.actors.ordinary.id) + 10000;
	await local.dataSource.getRepository(MiUser).update(seeded.actors.ordinary.id, {
		isLocked: true, isBot: true, isExplorable: true, followersCount: 10, followingCount: 20, notesCount: 30,
	});
	// Assignment writes belong to #313. This is a pre-existing manual membership fixture.
	await local.dataSource.getRepository(MiRoleAssignment).insert({ id: seeded.codec.newId(Date.now()), roleId: seeded.roleId, userId: seeded.actors.ordinary.id });
	for (const runtime of [local, remote]) {
		runtime.roleMaterials.changes.invalidateLocal({ kind: 'role-definitions-changed', roleId: seeded.roleId });
	}
});
afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	await remote?.close();
	await local?.close();
	await database?.close();
});

test.each(conditions)('persisted create/update/delete evaluates condition %j as %j on the next operation', async (original, expected) => {
	const formula = original.type === 'roleAssignedTo' ? { ...original, roleId: seeded.roleId } : original;
	await expectPolicies({ canInvite: false });
	const roleId = await create({ condFormula: formula });
	await expectDefinition(roleId, formula);
	await expectPolicies({ canInvite: expected });
	const negated = { type: 'not', value: formula };
	expect((await request('update', { roleId, condFormula: negated })).status).toBe(204);
	expect((await local.dataSource.getRepository(MiRole).findOneByOrFail({ id: roleId })).condFormula).toEqual(negated);
	await expectDefinition(roleId, negated);
	await expectPolicies({ canInvite: !expected });
	expect((await request('delete', { roleId })).status).toBe(204);
	expect(await local.dataSource.getRepository(MiRole).findOneBy({ id: roleId })).toBeNull();
	await expectDefinition(roleId, null);
	await expectPolicies({ canInvite: false });
});

test('created conditional roles do not chain; a pre-existing assignment expires at equality without deleting its row', async () => {
	const expiry = at;
	await local.dataSource.getRepository(MiRoleAssignment).update({ roleId: seeded.roleId }, { expiresAt: new Date(expiry) });
	const direct = await create({ policies: {} });
	await create({ condFormula: { type: 'roleAssignedTo', roleId: direct }, policies: { canInvite: policy(true, 2) } });
	await create({ condFormula: { type: 'roleAssignedTo', roleId: seeded.roleId }, policies: { canInvite: policy(true, 2) } });
	expect((await effective(undefined, remote, expiry - 1)).canInvite).toBe(true);
	expect((await effective(undefined, remote, expiry)).canInvite).toBe(false);
	expect(await local.dataSource.getRepository(MiRoleAssignment).countBy({ roleId: seeded.roleId })).toBe(1);
	expect((await request('delete', { roleId: direct })).status).toBe(204);
	await expectPolicies({ canInvite: false });
});

function allPolicies(boolean: boolean, number: number, chat: string, fileTypes: string[]) {
	return Object.fromEntries(Object.entries(baseline).map(([key, value]) => {
		if (typeof value === 'boolean') {
			return [key, boolean];
		}
		if (typeof value === 'number') {
			return [key, number];
		}
		if (key === 'chatAvailability') {
			return [key, chat];
		}
		return [key, fileTypes];
	}));
}

test('all 39 policies flow through default replacement, create priority/useDefault, update and delete while an old operation stays fixed', async () => {
	expect(Object.keys(baseline)).toHaveLength(39);
	const active = open();
	try {
		expect(await active.session.getEffectivePolicies(seeded.actors.ordinary.id)).toEqual({ ...baseline, maxFileSizeMb: 19 });
		const first = allPolicies(false, 11, 'readonly', [' image/* ', '', 'image/*']);
		const second = { ...allPolicies(true, 13, 'available', [' image/png ', '', 'image/png']), maxFileSizeMb: 31 };
		const lowValues = allPolicies(false, 2, 'unavailable', ['audio/*']);
		const low = await create({ policies: Object.fromEntries(Object.entries(lowValues).map(([key, value]) => [key, policy(value, 1)])) });
		const high = await create({ policies: Object.fromEntries(Object.keys(baseline).map(key => [key, policy(null, 2, true)])) });
		for (const policies of [first, second]) {
			expect((await request('update-default-policies', { policies })).status).toBe(204);
			expect((await local.dataSource.getRepository(MiMeta).findOneByOrFail({ id: 'singleton' })).policies).toEqual(policies);
			const expected = { ...policies, uploadableFileTypes: policies === first ? ['image/*'] : ['image/png'], maxFileSizeMb: policies === first ? 11 : 19 };
			for (const actor of ['ordinary', 'root']) {
				await expectPolicies(expected, seeded.actors[actor].id);
			}
			const anonymous = open();
			try {
				expect(await anonymous.session.getEffectivePolicies(null)).toEqual(policies);
			} finally {
				anonymous.evaluation.close();
			}
		}
		const highValues = allPolicies(true, 5, 'readonly', ['video/*']);
		expect((await request('update', { roleId: high, policies: Object.fromEntries(Object.entries(highValues).map(([key, value]) => [key, policy(value, 2)])) })).status).toBe(204);
		for (const actor of ['ordinary', 'root']) {
			await expectPolicies(highValues, seeded.actors[actor].id);
		}
		expect((await request('delete', { roleId: high })).status).toBe(204);
		for (const actor of ['ordinary', 'root']) {
			await expectPolicies(lowValues, seeded.actors[actor].id);
		}
		expect((await request('delete', { roleId: low })).status).toBe(204);
		await expectPolicies({ ...second, uploadableFileTypes: ['image/png'], maxFileSizeMb: 19 });
		expect(await active.session.getEffectivePolicies(seeded.actors.ordinary.id)).toEqual({ ...baseline, maxFileSizeMb: 19 });
	} finally {
		active.evaluation.close();
	}
});

test('created and deleted moderator eligibility controls the next real API operation while root retains ordinary policies', async () => {
	const token = seeded.actors.ordinary.token;
	expect((await request('list', {}, token)).status).toBe(403);
	const roleId = await create({ isModerator: true, policies: { canInvite: policy(false, 2) } });
	expect((await request('list', {}, token)).status).toBe(200);
	for (const actor of ['ordinary', 'root']) {
		await expectPolicies({ canInvite: false }, seeded.actors[actor].id);
	}
	const { evaluation, session } = open();
	try {
		expect(await session.getPrivileges(seeded.actors.root.id)).toEqual({ isAdministrator: true, isModerator: true });
		expect(await session.getPrivileges(seeded.actors.ordinary.id)).toEqual({ isAdministrator: false, isModerator: true });
	} finally {
		evaluation.close();
	}
	expect((await request('delete', { roleId })).status).toBe(204);
	expect((await request('list', {}, token)).status).toBe(403);
	expect((await request('list')).status).toBe(200);
});
