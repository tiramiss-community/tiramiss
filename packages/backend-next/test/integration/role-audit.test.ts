/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import ts from 'typescript';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { MiAccessToken, MiApp, MiMeta, MiModerationLog, MiRole, MiRoleAssignment, MiUser } from 'backend-upstream/entities';
import { createRoleHttpApp } from '../../src/composition/role-http.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { seedRoleHttp } from '../helpers/role-http.js';

const fixture = readFileSync(new URL('../fixtures/role-crud/RoleService.methods.ts.txt', import.meta.url), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('../fixtures/role-crud/manifest.json', import.meta.url), 'utf8'));
const Reference = new Function(`${ts.transpileModule(fixture, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}; return ReferenceRoleService;`)();
const input = {
	name: 'audited', description: 'original snapshot', color: null, iconUrl: null, target: 'manual',
	condFormula: { type: 'isLocal' }, policies: { unknown: { value: true } },
	isPublic: false, isModerator: false, isAdministrator: false, isExplorable: true,
	asBadge: true, preserveAssignmentOnMoveAccount: true, canEditMembersByModerator: false, displayOrder: 3,
};
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let seeded: Awaited<ReturnType<typeof seedRoleHttp>>;
let server: Server;
let origin: string;
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
const request = (operation: string, body: object, actor = 'root') => fetch(`${origin}/api/admin/roles/${operation}`, {
	method: 'POST', headers: { 'Content-Type': 'application/json' },
	body: JSON.stringify({ ...body, i: seeded.actors[actor].token }),
});
const logs = async () => (await resources.dataSource.getRepository(MiModerationLog).find()).map(row => ({
	userId: row.userId, type: row.type, info: row.info,
}));

async function reference(operation: 'create' | 'delete', row: MiRole, actorId: string, failStorage = false) {
	const recorded: unknown[] = [];
	const service = new Reference();
	Object.assign(service, {
		idService: { gen: () => row.id },
		rolesRepository: {
			insertOne: async () => {
				if (failStorage) {
throw new Error('storage failure');
}
				return row;
			},
			delete: async () => {
				if (failStorage) {
throw new Error('storage failure');
}
			},
		},
		globalEventService: { publishInternalEvent: () => {} },
		moderationLogService: { log: (actor: { id: string }, type: string, info: object) => recorded.push(json({ userId: actor.id, type, info })) },
	});
	const result = operation === 'create' ? service.create(row, { id: actorId }) : service.delete(row, { id: actorId });
	if (failStorage) {
		await expect(result).rejects.toThrow('storage failure');
	} else {
		await result;
	}
	return recorded;
}

beforeAll(async () => {
	expect(manifest.commit).toBe('8e07cf085adf7009583d234a208e30436f020e26');
	expect(createHash('sha256').update(fixture).digest('hex')).toBe(manifest.files['RoleService.methods.ts.txt']);
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('role-audit-test', () => {}));
	server = await listenHttp(createRoleHttpApp(resources, database.config), { port: 0 });
	origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
	if (server) {
await closeHttp(server);
}
	await resources?.close();
	await database?.close();
});
beforeEach(async () => {
	await resources.dataSource.query('DROP TRIGGER IF EXISTS role_audit_storage_failure ON role');
	await resources.dataSource.query('ALTER TABLE moderation_log DROP CONSTRAINT IF EXISTS role_audit_failure');
	for (const entity of [MiAccessToken, MiApp, MiRoleAssignment, MiModerationLog, MiRole, MiUser, MiMeta]) {
		await resources.dataSource.getRepository(entity).deleteAll();
	}
	seeded = await seedRoleHttp(resources.dataSource);
	resources.roleMaterials.changes.invalidateLocal({ kind: 'role-definitions-changed', roleId: seeded.roleId });
});

test.each(['root', 'administrator', 'writeScope'])('%s create/delete persist exactly the pinned source actor, type and full info once', async actor => {
	const response = await request('create', input, actor);
	expect(response.status).toBe(200);
	const { id } = await response.json();
	const row = await resources.dataSource.getRepository(MiRole).findOneByOrFail({ id });
	const created = await reference('create', row, seeded.actors[actor].id);
	expect(await logs()).toEqual(created);

	expect((await request('delete', { roleId: id }, actor)).status).toBe(204);
	const expected = [...created, ...await reference('delete', row, seeded.actors[actor].id)];
	expect(await logs()).toEqual(expect.arrayContaining(expected));
	expect(await logs()).toHaveLength(2);
	expect(await resources.dataSource.getRepository(MiRole).findOneBy({ id })).toBeNull();
});

test.each(['moderator', 'ordinary', 'suspended', 'expired', 'readScope'])('%s create/delete rejection emits no audit and preserves roles', async actor => {
	const before = await resources.dataSource.getRepository(MiRole).find({ order: { id: 'ASC' } });
	for (const [operation, body] of [['create', input], ['delete', { roleId: seeded.roleId }]] as const) {
		expect((await request(operation, body, actor)).status).toBe(403);
		expect(await logs()).toEqual([]);
	}
	expect(await resources.dataSource.getRepository(MiRole).find({ order: { id: 'ASC' } })).toEqual(before);
});

test('missing delete target emits no audit; creation has no existing-target lookup', async () => {
	const response = await request('delete', { roleId: 'missing' });
	expect(response.status).toBe(400);
	expect(await response.json()).toHaveProperty('error.id', 'de0d6ecd-8e0a-4253-88ff-74bc89ae3d45');
	expect(await logs()).toEqual([]);
});

test.each(['create', 'delete'] as const)('%s actual role storage failure preserves rows and emits no audit, matching source ordering', async operation => {
	const before = await resources.dataSource.getRepository(MiRole).find({ order: { id: 'ASC' } });
	await resources.dataSource.query(`CREATE OR REPLACE FUNCTION role_audit_reject_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'role audit storage failure'; END $$`);
	await resources.dataSource.query(`CREATE TRIGGER role_audit_storage_failure BEFORE INSERT OR DELETE ON role FOR EACH ROW EXECUTE FUNCTION role_audit_reject_write()`);
	expect((await request(operation, operation === 'create' ? input : { roleId: seeded.roleId })).status).toBe(500);
	expect(await logs()).toEqual(await reference(operation, before[0], seeded.actors.root.id, true));
	expect(await resources.dataSource.getRepository(MiRole).find({ order: { id: 'ASC' } })).toEqual(before);
});

test.each(['create', 'delete'] as const)('%s actual audit failure rolls back the role (approved transactional difference)', async operation => {
	const before = await resources.dataSource.getRepository(MiRole).find({ order: { id: 'ASC' } });
	await resources.dataSource.query("ALTER TABLE moderation_log ADD CONSTRAINT role_audit_failure CHECK (type NOT IN ('createRole', 'deleteRole'))");
	expect((await request(operation, operation === 'create' ? input : { roleId: seeded.roleId })).status).toBe(500);
	expect(await logs()).toEqual([]);
	expect(await resources.dataSource.getRepository(MiRole).find({ order: { id: 'ASC' } })).toEqual(before);
});
