/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { MoreThan } from 'typeorm';
import { MiMeta, MiUser } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { countOnlineUsers } from '../../src/platform/database/public-status.js';
import { readNoteAuthors } from '../../src/platform/database/note-authors.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { publicStatusSource, sourceOnlineStatus } from '../helpers/public-status-source.js';
import observations from '../../../../docs/superpowers/compatibility/public-status/observations.json' with { type: 'json' };
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let server: Server;
let url: string;
const now = observations.now;
const token = '0123456789abcdef';
const rows = [
	{ id: 'recent', lastActiveDate: new Date(now - 599999), token },
	{ id: 'exact', lastActiveDate: new Date(now - 600000) },
	{ id: 'older', lastActiveDate: new Date(now - 600001) },
	{ id: 'future', lastActiveDate: new Date(now + 1) },
	{ id: 'remote', lastActiveDate: new Date(now), host: 'remote.test' },
	{ id: 'suspended', lastActiveDate: new Date(now), isSuspended: true },
	{ id: 'hidden', lastActiveDate: new Date(now), hideOnlineStatus: true },
	{ id: 'missing', lastActiveDate: null },
	{ id: 'active', lastActiveDate: new Date(now - 259199999) },
	{ id: 'offline', lastActiveDate: new Date(now - 259200000) },
];

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('public-status-test', () => {}));
	await resources.dataSource.getRepository(MiUser).insert(rows.map(row => ({ username: row.id, usernameLower: row.id, ...row })));
	await resources.dataSource.getRepository(MiMeta).update((await resources.meta.fetch()).id, { enableServerMachineStats: false });
	await resources.meta.fetch(true);
	vi.spyOn(Date, 'now').mockReturnValue(now);
	server = await listenHttp(createBackendHttpApp(resources, database.config), { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
	vi.restoreAllMocks();
	if (server) {
		await closeHttp(server);
	}
	await resources?.close();
	await database?.close();
});
const request = (operation: string, input: object = {}) => fetch(`${url}/api/${operation}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });

test('real PG strict cutoff agrees with the pinned callback, counting remote/suspended/hidden/future users', async () => {
	const source = publicStatusSource('get-online-users-count', { usersRepository: resources.dataSource.getRepository(MiUser) }, { MoreThan, USER_ONLINE_THRESHOLD: observations.constants.USER_ONLINE_THRESHOLD, Date });
	const expected = await source();
	expect(expected).toEqual({ count: 5 });
	expect(await countOnlineUsers(resources.dataSource.manager, new Date(now - 600000))).toBe(5);
	const response = await request('get-online-users-count');
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual(expected);
});

test('normal persisted author projection uses the same online/active/hidden boundaries', async () => {
	const users = await resources.dataSource.getRepository(MiUser).find();
	const authors = await readNoteAuthors(resources.dataSource.manager, users.map(user => user.id), null, await resources.meta.fetch(), { url: database.config.url, createdAtFromId: () => 0 }, now, new Map());
	for (const user of users) {
		expect(authors.get(user.id)!.view.onlineStatus).toBe(sourceOnlineStatus(user, now));
	}
});

test('normal listening HTTP returns pinned time and disabled public machine fields', async () => {
	expect(await (await request('ping')).json()).toEqual(observations.ping);
	expect(await (await request('server-info')).json()).toEqual(observations.machine[0].result);
	expect((await fetch(`${url}/api/ping`)).status).toBe(405);
});

for (const operation of ['server-info', 'get-online-users-count']) {
	test(`${operation} GET has public max-age=60 only without credentials; POST has none`, async () => {
		expect((await fetch(`${url}/api/${operation}`)).headers.get('Cache-Control')).toBe('public, max-age=60');
		expect((await fetch(`${url}/api/${operation}?i=${token}`)).headers.get('Cache-Control')).toBe('private, max-age=0, must-revalidate');
		expect((await request(operation)).headers.get('Cache-Control')).toBe('private, max-age=0, must-revalidate');
		expect((await request(operation, { i: 'invalid' })).status).toBe(401);
	});
}

test('machine setting changes follow the shared Meta cache and enabled statistics read the real operating system', async () => {
	await resources.dataSource.getRepository(MiMeta).update((await resources.meta.fetch()).id, { enableServerMachineStats: true });
	expect(await (await request('server-info')).json()).toEqual(observations.machine[0].result);
	await resources.meta.fetch(true);
	const response = await request('server-info');
	expect(response.status).toBe(200);
	const result = await response.json();
	expect(Object.keys(result).sort()).toEqual(['cpu', 'fs', 'machine', 'mem']);
	expect(result.machine).not.toBe('?');
	expect(result.cpu.cores).toBeGreaterThan(0);
	expect(result.mem.total).toBeGreaterThan(0);
	expect(result.fs.total).toBeGreaterThan(0);
	await resources.dataSource.getRepository(MiMeta).update((await resources.meta.fetch()).id, { enableServerMachineStats: false });
	await resources.meta.fetch(true);
});

test('DB count failure reaches HTTP 500 without successful cache header and recovers after restoration', async () => {
	await resources.dataSource.query('ALTER TABLE "user" RENAME TO "public_status_user_fault"');
	try {
		const response = await fetch(`${url}/api/get-online-users-count`);
		expect(response.status).toBe(500);
		expect(response.headers.get('Cache-Control')).toBe('private, max-age=0, must-revalidate');
		expect(await response.json()).toHaveProperty('error.code', 'INTERNAL_ERROR');
		expect((await request('ping')).status).toBe(200);
	} finally {
		await resources.dataSource.query('ALTER TABLE "public_status_user_fault" RENAME TO "user"');
	}
	expect(await (await request('get-online-users-count')).json()).toEqual({ count: 5 });
});
