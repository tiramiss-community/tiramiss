/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { MiRegistrationTicket, MiUser, MiMeta, MiRole, MiRoleAssignment, MiApp, MiAccessToken } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { listenHttp, closeHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import type { Server } from 'node:http';
const directory = new URL('../../../../docs/superpowers/compatibility/invites/', import.meta.url);
const corpus = JSON.parse(readFileSync(new URL('corpus.json', directory), 'utf8')) as {
	now: number; users: { id: string; username: string; usernameLower: string; host: null }[];
	tickets: { id: string; code: string; createdById: string | null; usedById: string | null; usedAt: string | null; expiresAt: string | null }[];
	cases: { id: string; endpoint: string; actor: string; input: object; policies?: object; parallel?: string[]; fail?: boolean; collision?: boolean; clockStart?: number; afterCountNow?: number; mutateSelected?: boolean }[];
};
interface Observation { id: string; results: unknown[]; state: unknown }
let source: { cases: Observation[] };
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let origin: string;
const token = (id: string) => `invite${id.padEnd(10, '0')}`;
beforeAll(async () => {
	database = await createTestDatabase(); await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('invites-http', () => {}));
	await resources.dataSource.getRepository(MiUser).insert(corpus.users.map(user => ({ ...user, token: token(user.id) })));
	await resources.dataSource.getRepository(MiMeta).insert({ id: 'singleton', rootUserId: 'admin' });
	await resources.dataSource.getRepository(MiRole).insert({ id: 'moderator', name: 'Moderator', description: '', target: 'manual', updatedAt: new Date(), lastUsedAt: new Date(), isModerator: true });
	await resources.dataSource.getRepository(MiRoleAssignment).insert({ id: 'modassignment', roleId: 'moderator', userId: 'mod' });
	if (process.env.BACKEND_NEXT_UPSTREAM_PATH) {
		const observed = execFileSync(process.execPath, [new URL('source-probe.mjs', directory).pathname, '--pg'], {
			input: JSON.stringify({ database: database.config.database }), encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024,
			env: { ...process.env, UPSTREAM_ROOT: process.env.BACKEND_NEXT_UPSTREAM_PATH },
		});
		if (process.env.INVITES_WRITE_OBSERVATIONS === '1') {
			writeFileSync(new URL('observations.json', directory), observed);
		} else {
			expect(JSON.parse(observed)).toEqual(JSON.parse(readFileSync(new URL('observations.json', directory), 'utf8')));
		}
	}
	source = JSON.parse(readFileSync(new URL('observations.json', directory), 'utf8')) as typeof source;
	app = createBackendHttpApp(resources, database.config); server = await listenHttp(app, { port: 0 });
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
	await resources?.close(); await database?.close();
});

async function reset(policies: object = {}) {
	await resources.dataSource.getRepository(MiMeta).createQueryBuilder().update().set({ policies: () => 'CAST(:policies AS jsonb)' }).where('id = :id', { id: 'singleton' }).setParameter('policies', JSON.stringify({ canInvite: true, inviteLimit: 10, inviteLimitCycle: 60, inviteExpirationTime: 30, ...policies })).execute();
	const tickets = resources.dataSource.getRepository(MiRegistrationTicket);
	await tickets.createQueryBuilder().delete().execute();
	await tickets.insert(corpus.tickets.map(row => ({ ...row, usedAt: row.usedAt ? new Date(row.usedAt) : null, expiresAt: row.expiresAt ? new Date(row.expiresAt) : null })));
}

async function call(endpoint: string, input: object, bearer: string | null = token('alice')) {
	return fetch(`${origin}/api/${endpoint}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(input) });
}

const fixtureIds = new Set(corpus.tickets.map(row => row.id));

function normalize(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(normalize);
	}
	if (value && typeof value === 'object') {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
			(key === 'createdBy' || key === 'usedBy') && item ? { id: item.id, username: item.username }
				: key === 'id' && !fixtureIds.has(item) && !corpus.users.some(user => user.id === item) ? 'generated'
					: key === 'code' && !item.startsWith('FIXTURE') ? 'RANDOM__' + item.slice(8) : normalize(item)]));
	}
	return value;
}

for (const c of corpus.cases) {
	test(`normal HTTP/PG matches fixed invite source: ${c.id}`, async () => {
		await reset(c.policies);
		const tickets = resources.dataSource.getRepository(MiRegistrationTicket);
		let clock = c.clockStart ?? corpus.now;
		vi.spyOn(Date, 'now').mockImplementation(() => clock);
		if (c.mutateSelected) {
			const users = resources.dataSource.getRepository(MiUser);
			await users.insert({ id: 'joinrace', username: 'before', usernameLower: 'before' });
			await tickets.update(corpus.tickets.find(row => row.usedAt)!.id, { usedById: 'joinrace' });
			const builder = tickets.createQueryBuilder.bind(tickets);
			vi.spyOn(tickets, 'createQueryBuilder').mockImplementation((...args) => {
				const query = builder(...args);
				const getMany = query.getMany.bind(query);
				query.getMany = async () => {
					const rows = await getMany();
					await users.delete('joinrace');
					return rows;
				};
				return query;
			});
		}
		if (c.collision) {
			const insert = tickets.insert.bind(tickets);
			vi.spyOn(tickets, 'insert').mockImplementation(entity => {
				if (!Array.isArray(entity) && typeof entity.code === 'string') {
					entity.code = '22222222' + entity.code.slice(8);
				}
				return insert(entity);
			});
		}
		if (c.fail) {
			await resources.dataSource.query(`CREATE FUNCTION fail_invite_http() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture failure'; END $$`);
			await resources.dataSource.query('CREATE TRIGGER invite_http_failure BEFORE INSERT ON registration_ticket FOR EACH ROW EXECUTE FUNCTION fail_invite_http()');
		}
		let reads = 0;
		let release!: () => void;
		const barrier = new Promise<void>(resolve => {
			release = resolve;
		});
		const originalCount = tickets.countBy.bind(tickets);
		if (c.afterCountNow) {
			vi.spyOn(tickets, 'countBy').mockImplementation(async (...args) => {
				const count = await originalCount(...args);
				clock = c.afterCountNow!;
				return count;
			});
		}
		if (c.parallel && !c.collision) {
			vi.spyOn(tickets, 'countBy').mockImplementation(async (...args) => {
				const count = await originalCount(...args);
				if (++reads === c.parallel!.length) {
					release();
				}
				await barrier;
				return count;
			});
		}
		try {
			const responses = await Promise.all((c.parallel ?? [c.actor]).map(actor => call(c.endpoint, c.input, token(actor))));
			const results = await Promise.all(responses.map(async response => {
				const body = response.status === 204 ? undefined : await response.json();
				if (body?.error) {
					expect(response.status).toBe(body.error.code === 'INTERNAL_ERROR' ? 500 : body.error.code === 'ROLE_PERMISSION_DENIED' ? 403 : 400);
					return ['INVALID_PARAM', 'INTERNAL_ERROR'].includes(body.error.code) ? { error: { code: body.error.code } } : { error: body.error };
				}
				if (c.endpoint === 'invite/create' && response.ok) {
					expect(body.code).toMatch(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]+$/);
					expect(body.code).toHaveLength(13);
					expect(body.createdBy).toBeNull();
				}
				return body === undefined ? { status: response.status } : { status: response.status, result: normalize(body) };
			}));
			const expected = source.cases.find(row => row.id === c.id)!;
			expect(results.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual(expected.results);
			expect(normalize((await tickets.find({ order: { id: 'ASC' } })).map(({ id, code, createdById, usedById, usedAt, expiresAt, pendingUserId }) => ({ id, code, createdById, usedById, usedAt: usedAt?.toISOString() ?? null, expiresAt: expiresAt?.toISOString() ?? null, pendingUserId })))).toEqual(expected.state);
		} finally {
			release(); vi.restoreAllMocks();
			if (c.fail) {
				await resources.dataSource.query('DROP TRIGGER invite_http_failure ON registration_ticket'); await resources.dataSource.query('DROP FUNCTION fail_invite_http()');
			}
		}
	});
}

test('credential, suspended, policy and app scope gates preserve pinned order; moved user can invite', async () => {
	await reset();
	for (const operation of ['create', 'delete', 'limit', 'list']) {
		expect((await call('invite/' + operation, {}, null)).status).toBe(401);
	}
	await resources.dataSource.getRepository(MiApp).insert({ id: 'inviteapp', userId: 'alice', name: 'Invite', description: '', secret: 'invitesecret', permission: ['read:invite-codes'] });
	await resources.dataSource.getRepository(MiAccessToken).insert({ id: 'invitetoken', userId: 'alice', appId: 'inviteapp', token: 'inviteappraw', hash: 'inviteapphash', permission: [] });
	expect((await call('invite/list', {}, 'inviteapphash')).status).toBe(200);
	expect(await (await call('invite/create', {}, 'inviteapphash')).json()).toHaveProperty('error.code', 'PERMISSION_DENIED');
	await reset({ canInvite: false });
	expect(await (await call('invite/create', {}, 'inviteapphash')).json()).toHaveProperty('error.code', 'ROLE_PERMISSION_DENIED');
	await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: true });
	expect(await (await call('invite/create', {}, 'inviteapphash')).json()).toHaveProperty('error.code', 'YOUR_ACCOUNT_SUSPENDED');
	await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false, movedToUri: 'https://other.test/alice' });
	await reset({ inviteLimit: 0 });
	expect((await call('invite/create', {})).status).toBe(200);
});

test('saved ticket feeds limit/list/delete and assigned policy/administrator decisions', async () => {
	await reset({ inviteLimit: 10 });
	const before = await (await call('invite/limit', {})).json();
	const ticket = await (await call('invite/create', {})).json();
	expect(await (await call('invite/limit', {})).json()).toEqual({ remaining: before.remaining - 1 });
	const listed = await (await call('invite/list', {})).json();
	expect(listed).toContainEqual(expect.objectContaining({ id: ticket.id, createdBy: expect.objectContaining({ id: 'alice', username: 'alice' }) }));
	expect((await call('invite/delete', { inviteId: ticket.id })).status).toBe(204);
	expect(await (await call('invite/limit', {})).json()).toEqual(before);
	await reset({ canInvite: false });
	expect(await (await call('invite/list', {}, token('mod'))).json()).toHaveProperty('error.code', 'ROLE_PERMISSION_DENIED');
	await resources.dataSource.getRepository(MiRole).update('moderator', { isAdministrator: true });
	expect((await call('invite/list', {}, token('mod'))).status).toBe(200);
	await resources.dataSource.getRepository(MiRole).update('moderator', { isAdministrator: false });
	await resources.dataSource.getRepository(MiRole).createQueryBuilder().update().set({ policies: () => 'CAST(:policies AS jsonb)' }).where('id = :id', { id: 'moderator' }).setParameter('policies', JSON.stringify({ canInvite: { useDefault: false, priority: 1, value: true } })).execute();
	expect((await call('invite/list', {}, token('mod'))).status).toBe(200);
	await resources.dataSource.getRepository(MiRoleAssignment).update('modassignment', { expiresAt: new Date(0) });
	expect(await (await call('invite/list', {}, token('mod'))).json()).toHaveProperty('error.code', 'ROLE_PERMISSION_DENIED');
});

test('list keeps joined creator and usedBy snapshots when the used account is deleted after SELECT', async () => {
	await reset();
	const user = resources.dataSource.getRepository(MiUser);
	await user.insert({ id: 'joinrace', username: 'before', usernameLower: 'before' });
	const tickets = resources.dataSource.getRepository(MiRegistrationTicket);
	const row = corpus.tickets.find(ticket => ticket.usedAt)!;
	await tickets.update(row.id, { usedById: 'joinrace' });
	const select = tickets.createQueryBuilder.bind(tickets);
	let selected = false;
	const spy = vi.spyOn(tickets, 'createQueryBuilder').mockImplementation((...args) => {
		const query = select(...args);
		const getMany = query.getMany.bind(query);
		query.getMany = async () => {
			const rows = await getMany();
			if (!selected) {
				selected = true;
				await user.update('alice', { name: 'after SELECT' });
				await user.delete('joinrace');
			}
			return rows;
		};
		return query;
	});
	try {
		const response = await call('invite/list', {});
		expect(response.status).toBe(200);
		const rows = await response.json();
		expect(rows).toContainEqual(expect.objectContaining({ id: row.id, used: true, usedBy: expect.objectContaining({ id: 'joinrace', username: 'before' }), createdBy: expect.objectContaining({ id: 'alice', name: null }) }));
		expect(await tickets.findOneBy({ id: row.id })).toBeNull();
	} finally {
		spy.mockRestore();
		await user.update('alice', { name: null });
	}
});
