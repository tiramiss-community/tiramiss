/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { MiAccessToken, MiInstance, MiModerationLog } from 'backend-upstream/entities';
import observations from '../../../../docs/superpowers/compatibility/remote-user/instance-admin-observations.json' with { type: 'json' };
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { createTestLogger } from '../helpers/logger.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let seed: Awaited<ReturnType<typeof seedRoleHttp>>;
let server: Server;
let origin: string;
let instanceId: string;
const diagnostics: string[] = [];
const cacheKey = 'kvcache:federatedInstance:remote.test';
const row = () => resources.dataSource.getRepository(MiInstance).findOneByOrFail({ id: instanceId });
const audits = async () => (await resources.dataSource.getRepository(MiModerationLog).find()).map(log => ({ userId: log.userId, type: log.type, info: log.info }));
const post = (input: object, actor = 'moderator') => fetch(`${origin}/api/admin/federation/update-instance`, {
	method: 'POST', headers: { 'Content-Type': 'application/json' },
	body: JSON.stringify({ ...input, ...(actor === 'guest' ? {} : { i: seed.actors[actor].token }) }),
});

beforeAll(async () => {
	expect(observations.source).toBe('8e07cf085adf7009583d234a208e30436f020e26');
	const probe = readFileSync(new URL('../../../../docs/superpowers/compatibility/remote-user/instance-admin-source-probe.mjs', import.meta.url));
	expect(createHash('sha256').update(probe).digest('hex')).toBe(observations.probeSha256);
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createTestLogger('instance-audit-test', line => diagnostics.push(line)));
	seed = await seedRoleHttp(resources.dataSource);
	seed.actors.federationScope = { id: seed.actors.root.id, token: 'instance-audit-federation-scope' };
	await resources.dataSource.getRepository(MiAccessToken).insert({ id: seed.codec.newId(), userId: seed.actors.root.id,
		token: seed.actors.federationScope.token, hash: 'instance-audit-federation-hash', permission: ['write:admin:federation'] });
	instanceId = seed.codec.newId();
	server = await listenHttp(createBackendHttpApp(resources, database.config), { port: 0 });
	origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

beforeEach(async () => {
	await resources.instanceAdministration.idle();
	await resources.dataSource.getRepository(MiModerationLog).clear();
	await resources.dataSource.getRepository(MiInstance).deleteAll();
	await resources.dataSource.getRepository(MiInstance).insert({ id: instanceId, host: 'remote.test', firstRetrievedAt: new Date(), moderationNote: 'before' });
	await resources.redis.del(cacheKey);
	diagnostics.length = 0;
});

afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	await resources?.close();
	await database?.close();
});

// Replay the recorded literal upstream callbacks against the normal HTTP root and actual PG writes.
// Only the generated instance and actor IDs are substituted; all audit conditions and info come from the source observations.
for (const raw of observations.cases.filter(c => c.operation === 'update-instance')) {
	const c = raw as typeof raw & { state?: MiInstance['suspensionState']; host?: string; missing?: boolean; fail?: string };
	if (c.fail === 'read') {
		continue;
	}
	test(`source audit replay: ${c.id}`, async () => {
		await resources.dataSource.getRepository(MiInstance).update(instanceId, { host: c.host ?? 'remote.test', suspensionState: c.state ?? 'none' });
		const before = await row();
		if (c.fail === 'db') {
			await resources.dataSource.query("CREATE FUNCTION audit_551_reject() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'storage rejected'; END $$");
			await resources.dataSource.query('CREATE TRIGGER audit_551_reject BEFORE UPDATE ON instance FOR EACH ROW EXECUTE FUNCTION audit_551_reject()');
		}
		try {
			const response = await post(c.input);
			expect(response.status).toBe(c.expected.error ? 500 : 204);
			await resources.instanceAdministration.idle();
			const expectedAudits = c.expected.audits.map(audit => ({ userId: seed.actors.moderator.id, type: audit.type, info: { ...audit.info, id: instanceId } }));
			expect(await audits()).toEqual(expect.arrayContaining(expectedAudits));
			expect(await audits()).toHaveLength(expectedAudits.length);
			if (c.expected.error) {
				expect(await row()).toEqual(before);
				expect(await resources.redis.get(cacheKey)).toBeNull();
			} else {
				expect(await row()).toMatchObject({ ...c.expected.row, id: instanceId });
			}
		} finally {
			if (c.fail === 'db') {
				await resources.dataSource.query('DROP TRIGGER audit_551_reject ON instance');
				await resources.dataSource.query('DROP FUNCTION audit_551_reject()');
			}
		}
	});
}

const changes = [
	{ type: 'suspendRemoteInstance', before: 'none', input: { isSuspended: true }, info: {} },
	{ type: 'unsuspendRemoteInstance', before: 'goneSuspended', input: { isSuspended: false }, info: {} },
	{ type: 'updateRemoteInstanceNote', before: 'none', input: { moderationNote: '' }, info: { before: 'before', after: '' } },
] as const;

for (const change of changes) {
	for (const actor of ['root', 'administrator', 'moderator', 'federationScope']) {
		test(`${change.type}: ${actor} persists the complete actor/type/info exactly once`, async () => {
			await resources.dataSource.getRepository(MiInstance).update(instanceId, { suspensionState: change.before });
			expect((await post({ host: 'REMOTE.TEST', ...change.input }, actor)).status).toBe(204);
			await resources.instanceAdministration.idle();
			expect(await audits()).toEqual([{ userId: seed.actors[actor].id, type: change.type, info: { id: instanceId, host: 'remote.test', ...change.info } }]);
		});
	}
	for (const [actor, status] of [['guest', 401], ['invalid', 401], ['ordinary', 403], ['suspended', 403], ['expired', 403], ['readScope', 403]] as const) {
		test(`${change.type}: ${actor} leaves all instance rows and audit records untouched`, async () => {
			await resources.dataSource.getRepository(MiInstance).update(instanceId, { suspensionState: change.before });
			const before = await resources.dataSource.getRepository(MiInstance).find();
			expect((await post({ host: 'remote.test', ...change.input }, actor)).status).toBe(status);
			await resources.instanceAdministration.idle();
			expect(await audits()).toEqual([]);
			expect(await resources.dataSource.getRepository(MiInstance).find()).toEqual(before);
			expect(await resources.redis.get(cacheKey)).toBeNull();
		});
	}
	test(`${change.type}: missing instance emits no audit and leaves stored rows unchanged`, async () => {
		const before = await resources.dataSource.getRepository(MiInstance).find();
		expect((await post({ host: 'missing.test', ...change.input })).status).toBe(500);
		await resources.instanceAdministration.idle();
		expect(await audits()).toEqual([]);
		expect(await resources.dataSource.getRepository(MiInstance).find()).toEqual(before);
		expect(await resources.redis.get(cacheKey)).toBeNull();
	});
	test(`${change.type}: actual instance storage failure never starts an audit`, async () => {
		await resources.dataSource.getRepository(MiInstance).update(instanceId, { suspensionState: change.before });
		const before = await row();
		await resources.dataSource.query("CREATE FUNCTION audit_551_reject() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'storage rejected'; END $$");
		await resources.dataSource.query('CREATE TRIGGER audit_551_reject BEFORE UPDATE ON instance FOR EACH ROW EXECUTE FUNCTION audit_551_reject()');
		try {
			expect((await post({ host: 'remote.test', ...change.input })).status).toBe(500);
			await resources.instanceAdministration.idle();
			expect(await audits()).toEqual([]);
			expect(await row()).toEqual(before);
			expect(await resources.redis.get(cacheKey)).toBeNull();
		} finally {
			await resources.dataSource.query('DROP TRIGGER audit_551_reject ON instance');
			await resources.dataSource.query('DROP FUNCTION audit_551_reject()');
		}
	});
	test(`${change.type}: actual audit storage failure preserves HTTP success and the saved instance`, async () => {
		await resources.dataSource.getRepository(MiInstance).update(instanceId, { suspensionState: change.before });
		await resources.dataSource.query(`ALTER TABLE moderation_log ADD CONSTRAINT audit_551_reject CHECK (type <> '${change.type}')`);
		try {
			expect((await post({ host: 'remote.test', ...change.input })).status).toBe(204);
			await resources.instanceAdministration.idle();
			expect(await audits()).toEqual([]);
			expect(await row()).toMatchObject(change.type === 'updateRemoteInstanceNote' ? { moderationNote: '' } : { suspensionState: change.type === 'suspendRemoteInstance' ? 'manuallySuspended' : 'none' });
			expect(diagnostics.filter(line => line.includes('instance-admin.failed') && line.includes('audit'))).toHaveLength(1);
		} finally {
			await resources.dataSource.query('ALTER TABLE moderation_log DROP CONSTRAINT audit_551_reject');
		}
	});
}
