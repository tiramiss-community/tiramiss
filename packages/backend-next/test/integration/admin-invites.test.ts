/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { MiRegistrationTicket, MiModerationLog, MiUser, MiMeta, MiRole, MiRoleAssignment, MiApp, MiAccessToken } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { listenHttp, closeHttp } from '../../src/processes/http.js';
import { compareUsedAtTies, createTicketNormalizer } from '../helpers/admin-invite-comparison.js';
import { createTestDatabase } from '../helpers/database.js';
import type { Server } from 'node:http';
const directory = new URL('../../../../docs/superpowers/compatibility/admin-invites/', import.meta.url);
const corpus = JSON.parse(readFileSync(new URL('corpus.json', directory), 'utf8')) as {
	now: number; users: { id: string; username: string; usernameLower: string; host: null }[];
	tickets: { id: string; code: string; createdById: string | null; usedById: string | null; usedAt: string | null; expiresAt: string | null }[];
	cases: { id: string; endpoint: string; actor: string; input: object; failAt?: number; auditFail?: boolean; userLoadFail?: boolean }[];
};
let source: { cases: { id: string; result: unknown; state: unknown; audit: unknown }[] };
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let origin: string;
const token = (id: string) => `invite${id.padEnd(10, '0')}`;
beforeAll(async () => {
	process.env.TZ = 'Asia/Tokyo';
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('admin-invites-http', () => {}));
	await resources.dataSource.getRepository(MiUser).insert(corpus.users.map(user => ({ ...user, token: token(user.id) })));
	await resources.dataSource.getRepository(MiMeta).insert({ id: 'singleton', rootUserId: 'admin', policies: () => "'{\"canInvite\":false}'::jsonb" });
	await resources.dataSource.getRepository(MiRole).insert({ id: 'moderator', name: 'Moderator', description: '', target: 'manual', updatedAt: new Date(), lastUsedAt: new Date(), isModerator: true });
	await resources.dataSource.getRepository(MiRoleAssignment).insert({ id: 'modassignment', roleId: 'moderator', userId: 'mod' });
	if (process.env.BACKEND_NEXT_UPSTREAM_PATH) {
		const observed = execFileSync(process.execPath, [fileURLToPath(new URL('source-probe.mjs', directory)), '--pg'], {
			input: JSON.stringify({ database: database.config.database }), encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
			env: { ...process.env, TZ: 'Asia/Tokyo', UPSTREAM_ROOT: process.env.BACKEND_NEXT_UPSTREAM_PATH },
		});
		if (process.env.ADMIN_INVITES_WRITE_OBSERVATIONS === '1') {
			writeFileSync(new URL('observations.json', directory), observed);
		} else {
			const compare = (record: typeof source) => ({ ...record, cases: record.cases.map(row => ({ ...row, result: compareUsedAtTies(corpus.cases.find(c => c.id === row.id)!.input, row.result) })) });
			expect(compare(JSON.parse(observed))).toEqual(compare(JSON.parse(readFileSync(new URL('observations.json', directory), 'utf8'))));
		}
	}
	source = JSON.parse(readFileSync(new URL('observations.json', directory), 'utf8')) as typeof source;
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
	vi.restoreAllMocks();
	if (server) {
		await closeHttp(server);
	}
	if (app) {
		await drainHttpAppWork(app);
	}
	await resources?.close();
	await database?.close();
});

async function reset() {
	await resources.dataSource.getRepository(MiModerationLog).createQueryBuilder().delete().execute();
	const tickets = resources.dataSource.getRepository(MiRegistrationTicket);
	await tickets.createQueryBuilder().delete().execute();
	await tickets.insert(corpus.tickets.map(row => ({ ...row, usedAt: row.usedAt ? new Date(row.usedAt) : null, expiresAt: row.expiresAt ? new Date(row.expiresAt) : null })));
}

async function call(endpoint: string, input: object, bearer: string | null = token('mod')) {
	return fetch(`${origin}/api/${endpoint}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(input) });
}

for (const c of corpus.cases) {
	test(`admin invite normal HTTP/PG matches pinned source: ${c.id}`, async () => {
		await reset();
		vi.spyOn(Date, 'now').mockReturnValue(corpus.now);
		const tickets = resources.dataSource.getRepository(MiRegistrationTicket);
		const pending: Promise<unknown>[] = [];
		const insert = tickets.insert.bind(tickets);
		let inserts = 0;
		vi.spyOn(tickets, 'insert').mockImplementation(entity => {
			const task = ++inserts === c.failAt ? Promise.reject(new Error('injected insert failure')) : insert(entity);
			pending.push(task);
			return task;
		});
		if (c.auditFail) {
			await resources.dataSource.query("CREATE FUNCTION fail_admin_invite_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected audit failure'; END $$");
			await resources.dataSource.query('CREATE TRIGGER fail_admin_invite_audit BEFORE INSERT ON moderation_log FOR EACH ROW EXECUTE FUNCTION fail_admin_invite_audit()');
		}
		if (c.userLoadFail) {
			vi.spyOn(resources.dataSource.getRepository(MiUser), 'findBy').mockRejectedValue(new Error('injected user loading failure'));
		}
		try {
			const response = await call(c.endpoint, c.input, token(c.actor));
			const body = await response.json();
			await Promise.allSettled(pending);
			await drainHttpAppWork(app);
			const saved = await tickets.find({ order: { id: 'ASC' } });
			const normalize = createTicketNormalizer(saved, corpus.tickets);
			const result = body.error ? { error: body.error.code === 'INTERNAL_ERROR' ? { code: body.error.code } : body.error } : { status: response.status, result: normalize(body) };
			const expected = source.cases.find(row => row.id === c.id)!;
			expect(compareUsedAtTies(c.input, result)).toEqual(compareUsedAtTies(c.input, expected.result));
			expect(response.status).toBe(body.error ? body.error.code === 'INTERNAL_ERROR' ? 500 : body.error.kind === 'permission' ? 403 : 400 : 200);
			const state = normalize(saved.map(({ id, code, createdById, usedById, usedAt, expiresAt, pendingUserId }) => ({ id, code, createdById, usedById, usedAt: usedAt?.toISOString() ?? null, expiresAt: expiresAt?.toISOString() ?? null, pendingUserId })));
			expect(state).toEqual(expected.state);
			const audit = normalize((await resources.dataSource.getRepository(MiModerationLog).find()).map(({ userId, type, info }) => ({ userId, type, info })));
			expect(audit).toEqual(expected.audit);
		} finally {
			if (c.auditFail) {
				await resources.dataSource.query('DROP TRIGGER fail_admin_invite_audit ON moderation_log');
				await resources.dataSource.query('DROP FUNCTION fail_admin_invite_audit()');
			}
			vi.restoreAllMocks();
		}
	});
}

test('native, scoped application, suspended and moved credentials preserve moderator gate before input', async () => {
	await reset();
	for (const operation of ['create', 'list']) {
		expect((await call(`admin/invite/${operation}`, {}, null)).status).toBe(401);
	}
	await resources.dataSource.getRepository(MiApp).insert({ id: 'admininviteapp', userId: 'mod', name: 'Invite', description: '', secret: 'admininvitesecret', permission: ['read:admin:invite-codes'] });
	await resources.dataSource.getRepository(MiAccessToken).insert({ id: 'admininvitetoken', userId: 'mod', appId: 'admininviteapp', token: 'admininviteappraw', hash: 'admininviteapphash', permission: [] });
	expect((await call('admin/invite/list', {}, 'admininviteapphash')).status).toBe(200);
	expect(await (await call('admin/invite/create', { count: 0 }, 'admininviteapphash')).json()).toHaveProperty('error.code', 'PERMISSION_DENIED');
	await resources.dataSource.getRepository(MiUser).update('mod', { isSuspended: true });
	expect(await (await call('admin/invite/create', { count: 0 }, 'admininviteapphash')).json()).toHaveProperty('error.code', 'YOUR_ACCOUNT_SUSPENDED');
	await resources.dataSource.getRepository(MiUser).update('mod', { isSuspended: false, movedToUri: 'https://other.test/mod' });
	const created = await call('admin/invite/create', { count: 2 });
	expect(created.status).toBe(200);
	const rows = await created.json();
	expect(rows).toHaveLength(2);
	expect(rows[0].createdBy).toBeNull();
	const listed = await (await call('admin/invite/list', {})).json();
	expect(listed).toContainEqual(expect.objectContaining({ id: rows[0].id, createdBy: expect.objectContaining({ id: 'mod' }) }));
});

test('live usedAt ordering distinguishes both non-null directions while keeping ties and nulls', async () => {
	await reset();
	for (const sort of ['+usedAt', '-usedAt']) {
		const response = await call('admin/invite/list', { type: 'all', sort });
		expect(response.status).toBe(200);
		const rows = await response.json() as { usedAt: string | null }[];
		const actual = rows.map(row => row.usedAt);
		const expected = (source.cases.find(row => row.id === `list-all-${sort}`)!.result as { result: { usedAt: string | null }[] }).result.map(row => row.usedAt);
		expect(actual).toEqual(expected);
		const used = actual.filter((date): date is string => date !== null);
		expect(new Set(used).size).toBe(2);
		expect(used.length).toBeGreaterThan(new Set(used).size);
		const nulls = actual.filter(date => date === null);
		expect(nulls.length).toBeGreaterThan(1);
		const reversed = [...used].reverse();
		const wrongDirection = sort === '+usedAt' ? [...reversed, ...nulls] : [...nulls, ...reversed];
		expect(wrongDirection).not.toEqual(expected);
	}
});
