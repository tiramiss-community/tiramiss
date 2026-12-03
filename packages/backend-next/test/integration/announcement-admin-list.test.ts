/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { MiAccessToken, MiAnnouncement, MiAnnouncementRead } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import { createAnnouncementAdminListSource } from '../helpers/announcement-admin-list-source.js';
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let seed: Awaited<ReturnType<typeof seedRoleHttp>>;
let server: Server;
let url: string;
let source: ReturnType<typeof createAnnouncementAdminListSource>;
let ids: string[];
const now = Date.parse('2026-12-03T00:00:00Z');
const json = (value: unknown) => JSON.parse(JSON.stringify(value));

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('announcement-admin-list-test', () => {}));
	seed = await seedRoleHttp(resources.dataSource);
	for (const scope of ['read', 'write']) {
		await resources.dataSource.getRepository(MiAccessToken).insert({ id: seed.codec.newId(), userId: seed.actors.moderator.id, token: `announcement-admin-${scope}`, hash: `announcement-admin-${scope}`, permission: [`${scope}:admin:announcements`] });
	}
	ids = Array.from({ length: 7 }, (_, i) => seed.codec.newId(now - 10000 + i * 1000));
	await resources.dataSource.getRepository(MiAnnouncement).insert([
		{ id: ids[0], title: 'active global', text: 'full fields', imageUrl: 'https://example.test/image', forExistingUsers: true, silence: true, needConfirmationToRead: true },
		{ id: ids[1], title: 'archived global', text: '', isActive: false, autoArchiveAt: new Date(now + 1), updatedAt: new Date(now - 1) },
		{ id: ids[2], title: 'exact deadline', text: '', autoArchiveAt: new Date(now) },
		{ id: ids[3], title: 'future deadline', text: '', autoArchiveAt: new Date(now + 1) },
		{ id: ids[4], title: 'past deadline', text: '', autoArchiveAt: new Date(now - 1) },
		{ id: ids[5], title: 'personal active', text: '', userId: seed.actors.ordinary.id },
		{ id: ids[6], title: 'personal inactive', text: '', userId: seed.actors.ordinary.id, isActive: false },
	]);
	await resources.dataSource.getRepository(MiAnnouncementRead).insert([
		{ id: 'read1', announcementId: ids[0], userId: seed.actors.ordinary.id },
		{ id: 'read2', announcementId: ids[0], userId: seed.actors.moderator.id },
	]);
	source = createAnnouncementAdminListSource(resources.dataSource.manager, now, seed.codec);
	vi.spyOn(Date, 'now').mockReturnValue(now);
	server = await listenHttp(createBackendHttpApp(resources, database.config), { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/admin/announcements/list`;
});
afterAll(async () => {
	vi.restoreAllMocks();
	if (server) {
		await closeHttp(server);
	}
	await resources?.close();
	await database?.close();
});

async function request(input: object = {}, token: string | null = seed.actors.moderator.token) {
	return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, i: token }) });
}

for (const status of ['active', 'archived', 'all'] as const) {
	for (const personal of [false, true]) {
		test(`normal HTTP with real PG equals pinned endpoint: ${status}, personal=${personal}`, async () => {
			const input = { status, ...(personal ? { userId: seed.actors.ordinary.id } : {}) };
			const response = await request(input);
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual(json(await source.call(input)));
		});
	}
}

test('default global active selection excludes exact/past deadline, preserves fields and counts every reader', async () => {
	const response = await request();
	const rows = await response.json();
	expect(rows.map((row: { id: string }) => row.id)).toEqual([ids[3], ids[0]]);
	expect(rows[1]).toMatchObject({ reads: 2, forExistingUsers: true, silence: true, needConfirmationToRead: true, userId: null });
	expect(rows).toEqual(json(await source.call({})));
});

for (const scenario of ['since', 'until', 'both', 'date', 'until-date', 'both-dates', 'id-precedence', 'zero', 'null-user', 'missing-user', 'limited'] as const) {
	test(`exclusive pagination/selection equals pinned source: ${scenario}`, async () => {
		const params = { since: { sinceId: ids[0] }, until: { untilId: ids[4] }, both: { sinceId: ids[0], untilId: ids[4] }, date: { sinceDate: now - 9500 }, 'until-date': { untilDate: now - 6500 }, 'both-dates': { sinceDate: now - 9500, untilDate: now - 6500 }, 'id-precedence': { sinceId: ids[0], untilDate: now - 6500 }, zero: { sinceDate: 0, untilDate: 0 }, 'null-user': { userId: null }, 'missing-user': { userId: seed.codec.newId(now + 10000) }, limited: { limit: 2 } }[scenario];
		const input = { status: 'all', ...params };
		const response = await request(input);
		const rows = await response.json();
		expect(response.status).toBe(200);
		expect(rows).toEqual(json(await source.call(input)));
	});
}

for (const [actor, status] of [['root', 200], ['administrator', 200], ['moderator', 200], ['ordinary', 403], ['expired', 403], ['suspended', 403], ['invalid', 401]] as const) {
	test(`persisted role gate: ${actor}`, async () => {
		expect((await request({}, seed.actors[actor].token)).status).toBe(status);
	});
}

test('credential and scope checks precede input, GET is rejected, success is private', async () => {
	expect(source.meta).toMatchObject({ requireModerator: true, requireCredential: true, kind: 'read:admin:announcements' });
	for (const [token, code] of [[null, 'CREDENTIAL_REQUIRED'], ['announcement-admin-write', 'PERMISSION_DENIED']] as const) {
		expect((await (await request({ limit: 0 }, token)).json()).error.code).toBe(code);
	}
	const allowed = await request({}, 'announcement-admin-read');
	expect(allowed.status).toBe(200);
	expect(allowed.headers.get('Cache-Control')).toBe('private, max-age=0, must-revalidate');
	expect((await fetch(url)).status).toBe(405);
	for (const input of [{ limit: 0 }, { limit: 101 }, { status: 'unknown' }, { userId: 123 }]) {
		expect((await request(input)).status).toBe(400);
		await expect(source.call(input)).rejects.toThrow();
	}
});

test('announcement/read query failures are HTTP 500 and recover without changing stored announcements', async () => {
	const before = await resources.dataSource.getRepository(MiAnnouncement).find({ order: { id: 'ASC' } });
	for (const table of ['announcement', 'announcement_read']) {
		await resources.dataSource.query(`ALTER TABLE "${table}" RENAME TO "${table}_fault"`);
		try {
			await expect(source.call({ status: 'all' })).rejects.toThrow();
			if (table === 'announcement_read') {
				const emptyInput = { userId: seed.actors.root.id };
				expect(await source.call(emptyInput)).toEqual([]);
				const empty = await request(emptyInput);
				expect(empty.status).toBe(200);
				expect(await empty.json()).toEqual([]);
			}
			const response = await request({ status: 'all' });
			expect(response.status).toBe(500);
			expect((await response.json()).error.code).toBe('INTERNAL_ERROR');
			expect(response.headers.get('Cache-Control')).toBe('private, max-age=0, must-revalidate');
		} finally {
			await resources.dataSource.query(`ALTER TABLE "${table}_fault" RENAME TO "${table}"`);
		}
	}
	expect(await resources.dataSource.getRepository(MiAnnouncement).find({ order: { id: 'ASC' } })).toEqual(before);
	expect((await request()).status).toBe(200);
});
