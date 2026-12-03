/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiMeta, MiRole, MiRoleAssignment, MiUser } from 'backend-upstream/entities';
import { createRoleCrudApplication } from '../../src/composition/role-crud.js';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createAccessRequest } from '../../src/modules/access/public.js';
import { createAttemptEvaluation } from '../../src/modules/role/public.js';
import { createTestDatabase } from '../helpers/database.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import type { DataSource } from 'typeorm';

let primary: Awaited<ReturnType<typeof createTestDatabase>>;
let replica: Awaited<ReturnType<typeof createTestDatabase>>;
let primarySource: DataSource;
let replicaSource: DataSource;
let source: DataSource;
beforeAll(async () => {
	primary = await createTestDatabase();
	replica = await createTestDatabase();
	for (const database of [primary, replica]) {
		await migrateDatabase(database.config.database);
	}
	primarySource = await createDataSource(primary.config.database).initialize();
	replicaSource = await createDataSource(replica.config.database).initialize();
	source = await createDataSource({ ...primary.config.database, replicas: [replica.config.database], extra: { max: 1, connectionTimeoutMillis: 500 } }).initialize();
});
afterAll(async () => {
	await source?.destroy();
	await replicaSource?.destroy();
	await primarySource?.destroy();
	await replica?.close();
	await primary?.close();
});

test('admin list rejects revoked primary privileges even when the configured replica retains the assignment', async () => {
	const seeded = await seedRoleHttp(primarySource);
	// Two real PG databases model a replica that has not replayed the revocation.
	for (const [table, entity] of [['user', MiUser], ['meta', MiMeta], ['role', MiRole], ['role_assignment', MiRoleAssignment]] as const) {
		await replicaSource.getRepository(entity).save(await primarySource.query(`SELECT * FROM "${table}"`));
	}
	const app = createRoleCrudApplication({ dataSource: source, ids: seeded.codec, changes: { invalidateLocal: () => {}, publish: async () => {} }, publishInternalEvent: async () => {} });
	const list = () => app.listAdminRoles(createAccessRequest({ requireCredential: true, requireModerator: true, kind: 'read:admin:roles' }, { userId: seeded.actors.moderator.id, native: true }), {}, createAttemptEvaluation(Date.now()));
	expect(await list()).toHaveLength(5);
	await primarySource.getRepository(MiRoleAssignment).delete({ userId: seeded.actors.moderator.id });
	expect(await replicaSource.getRepository(MiRoleAssignment).countBy({ userId: seeded.actors.moderator.id })).toBe(1);
	await expect(list()).rejects.toMatchObject({ reason: 'MODERATOR_REQUIRED' });
	expect(await source.query('SELECT 1 AS value')).toEqual([{ value: 1 }]);
});
