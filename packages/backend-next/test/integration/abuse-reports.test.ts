/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiAbuseUserReport, MiAccessToken, MiMeta, MiModerationLog, MiUser, MiUserMemo, MiUserNotePining, MiUserProfile } from 'backend-upstream/entities';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { createAbuseReportWriter, renderAbuseReport } from '../../src/modules/abuse-reports/public.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createAbuseReportStore } from '../../src/platform/database/abuse-reports.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createAbuseReportsSource } from '../helpers/abuse-reports-source.js';
import { createTestDatabase } from '../helpers/database.js';
import { createPinnedUserDetail } from '../helpers/pinned-user-detail.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import type { Server } from 'node:http';
import type { Repository } from 'typeorm';
import type { MiAbuseReportFacts } from '../../src/modules/abuse-reports/public.js';

const start = Date.UTC(2022, 9, 1);
const endpoints = { list: 'admin/abuse-user-reports', update: 'admin/update-abuse-user-report' };
const readPermission = 'read:admin:abuse-user-reports';
const writePermission = 'write:admin:resolve-abuse-user-report';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let server: Server;
let app: ReturnType<typeof createBackendHttpApp>;
let url: string;
let actors: Awaited<ReturnType<typeof seedRoleHttp>>['actors'];
let reportIds: string[];
let remote: string;
let repository: Repository<MiAbuseUserReport>;
let logs: Repository<MiModerationLog>;
let source: ReturnType<typeof createAbuseReportsSource>;
let writer: ReturnType<typeof createAbuseReportWriter>;
let localFact: MiAbuseReportFacts;
let flagFact: MiAbuseReportFacts;
let queuedIds: string[];
let consumedIds: string[];

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('abuse-reports', () => {}));
	const db = resources.dataSource;
	const seeded = await seedRoleHttp(db);
	const { codec } = seeded;
	actors = seeded.actors;
	const id = (offset: number) => codec.newId(start + offset);
	remote = id(19000);
	const users = db.getRepository(MiUser);
	const profiles = db.getRepository(MiUserProfile);
	const pins = db.getRepository(MiUserNotePining);
	await users.insert({ id: remote, host: 'remote.test', uri: 'https://remote.test/users/reporter', username: 'remote', usernameLower: 'remote' });
	await profiles.insert([
		{ userId: actors.ordinary.id, description: 'Ordinary reporter', email: 'private@example.test', location: 'Earth' },
		{ userId: remote, description: 'Remote user' },
		{ userId: actors.moderator.id, description: 'Assigned moderator' },
		{ userId: actors.root.id, description: 'Instance owner' },
	]);
	await db.getRepository(MiUserMemo).insert({ id: id(9), userId: actors.moderator.id, targetUserId: actors.ordinary.id, memo: 'Private memo' });
	for (const [key, permission] of [['readOnly', [readPermission]], ['writeOnly', [writePermission]], ['wrongWrite', ['write:admin:abuse-user-reports']]] as const) {
		const token = `scope-report-${key}`;
		await db.getRepository(MiAccessToken).insert({ id: codec.newId(), userId: actors.moderator.id, token, hash: token, permission: [...permission] });
		actors[key] = { id: actors.moderator.id, token };
	}

	localFact = { reporterId: actors.ordinary.id, reporterHost: null, targetUserId: remote, targetUserHost: 'remote.test', comment: 'Local report' };
	flagFact = {
		reporterId: remote, reporterHost: 'remote.test', targetUserId: actors.ordinary.id, targetUserHost: null,
		comment: 'Flag content\n[\n  "http://example.test/users/flag-target"\n]',
	};
	repository = db.getRepository(MiAbuseUserReport);
	logs = db.getRepository(MiModerationLog);
	reportIds = Array.from({ length: 12 }, (_, index) => id(index * 1000));
	await repository.insert(reportIds.map((reportId, index) => ({
		...(index % 2 ? flagFact : localFact),
		id: reportId,
		// Origins come from stored report facts, independently of each current user row.
		reporterHost: index % 3 ? null : 'stored-reporter.test',
		targetUserHost: index % 4 ? 'stored-target.test' : null,
		comment: `Report ${index}`,
		resolved: index % 2 === 1,
		resolvedAs: index % 2 === 0 ? null : index % 3 ? 'accept' : 'reject',
		forwarded: index % 4 === 0,
		assigneeId: index % 2 ? actors.moderator.id : null,
		moderationNote: index === 2 ? 'before' : '',
	})));
	const userEntityService = createPinnedUserDetail({
		usersRepository: users, userProfilesRepository: profiles, userNotePiningsRepository: pins,
		config: { url: database.config.url, host: 'example.test' },
		meta: await db.getRepository(MiMeta).findOneByOrFail({ id: 'singleton' }),
		idService: { parse: (userId: string) => ({ date: new Date(codec.createdAtFromId(userId)) }) },
		roleService: {
			getUserBadgeRoles: async () => [], getUserRoles: async () => [],
			getUserPolicies: async () => ({ canPublicNote: true, chatAvailability: 'available' }),
		},
		customEmojiService: { populateEmojis: () => ({}) },
		noteEntityService: { packMany: async () => [] },
		federatedInstanceService: { federatedInstanceCache: { fetch: async () => null } },
		isLocalUser: (user: MiUser) => user.host === null,
	});
	const nextId = () => {
		const value = queuedIds.shift();
		if (value === undefined) {
			throw new Error('Unexpected ID allocation');
		}
		consumedIds.push(value);
		return value;
	};
	source = createAbuseReportsSource(db.manager, codec, nextId, userEntityService, actors.root.id);
	writer = createAbuseReportWriter({ newId: nextId, ...createAbuseReportStore(db.manager) });
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
});

afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	await resources?.close();
	await database?.close();
});

function post(endpoint: keyof typeof endpoints, input: object, token: string | null = actors.root.token) {
	return fetch(`${url}/${endpoints[endpoint]}`, {
		method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, i: token }),
	});
}

function json<T>(value: T): T {
	return JSON.parse(JSON.stringify(value));
}

const pages = [
	{ label: 'default limit and descending order', input: () => ({}), expected: [11, 10, 9, 8, 7, 6, 5, 4, 3, 2] },
	{ label: 'unknown state is ignored', input: () => ({ state: 'anything', limit: 2 }), expected: [11, 10] },
	{ label: 'unresolved remote reporter and local target', input: () => ({ state: 'unresolved', reporterOrigin: 'remote', targetUserOrigin: 'local' }), expected: [0] },
	{ label: 'resolved, local reporter and remote target', input: () => ({ state: 'resolved', reporterOrigin: 'local', targetUserOrigin: 'remote', limit: 2 }), expected: [11, 7] },
	{ label: 'ID since only', input: () => ({ sinceId: reportIds[3], limit: 2 }), expected: [4, 5] },
	{ label: 'ID until only', input: () => ({ untilId: reportIds[3], limit: 2 }), expected: [2, 1] },
	{ label: 'both ID bounds', input: () => ({ sinceId: reportIds[3], untilId: reportIds[7] }), expected: [6, 5, 4] },
	{ label: 'both date bounds', input: () => ({ sinceDate: start + 3500, untilDate: start + 7500 }), expected: [7, 6, 5, 4] },
	{ label: 'date since only', input: () => ({ sinceDate: start + 3500, limit: 2 }), expected: [4, 5] },
	{ label: 'date until only', input: () => ({ untilDate: start + 3500, limit: 2 }), expected: [3, 2] },
	{ label: 'ID takes precedence over date', input: () => ({ sinceId: reportIds[3], untilDate: start + 1500, limit: 2 }), expected: [4, 5] },
	{ label: 'exclusive bounds can return nothing', input: () => ({ sinceId: reportIds[3], untilId: reportIds[4] }), expected: [] },
	{ label: 'zero date is ignored', input: () => ({ untilDate: 0, limit: 1 }), expected: [11] },
];

test.each(pages)('matches source list $label over HTTP and PostgreSQL', async ({ input, expected }) => {
	const pinned = await source.call('list', input(), { id: actors.root.id });
	expect(pinned.status, JSON.stringify(pinned)).toBe(200);
	const response = await post('list', input());
	expect(response.status).toBe(pinned.status);
	const result = await response.json();
	expect(result).toEqual(json(pinned.body));
	expect(result.map((row: { id: string }) => row.id)).toEqual(expected.map(index => reportIds[index]));
});

test('renders reporter, target and optional assignee with anonymous user details', async () => {
	const input = { limit: 2 };
	const response = await post('list', input, actors.readOnly.token);
	const expected = await source.call('list', input, { id: actors.moderator.id, isModerator: true, permissions: [readPermission] });
	expect(expected.status, JSON.stringify(expected)).toBe(200);
	expect(response.status).toBe(expected.status);
	const rows = await response.json();
	expect(rows).toEqual(json(expected.body));
	expect(rows[0]).toMatchObject({
		reporter: { id: remote, host: 'remote.test', description: 'Remote user' },
		targetUser: { id: actors.ordinary.id, description: 'Ordinary reporter', memo: null },
		assignee: { id: actors.moderator.id, description: 'Assigned moderator' },
		resolved: true, resolvedAs: 'accept', forwarded: false,
	});
	expect(rows[0].targetUser).not.toHaveProperty('email');
	expect(rows[1].assignee).toBeNull();

	const row = await repository.findOneByOrFail({ id: reportIds[11] });
	const { reporter, targetUser, assignee } = rows[0];
	expect(json(renderAbuseReport(row, start + 11000, { reporter, targetUser, assignee }))).toEqual(json(await source.pack(row.id)));
});

test.each([
	{ actor: 'guest', status: 401 }, { actor: 'ordinary', status: 403 }, { actor: 'suspended', status: 403 },
	{ actor: 'expired', status: 403 }, { actor: 'moderator', status: 200 }, { actor: 'administrator', status: 200 },
	{ actor: 'writeOnly', status: 403 },
])('matches list authorization for $actor', async ({ actor, status }) => {
	const params = { limit: 1 };
	const principal = actors[actor];
	const expected = await source.call('list', params, principal ? {
		id: principal.id, isModerator: actor === 'moderator' || actor === 'writeOnly', isAdministrator: actor === 'administrator',
		isSuspended: actor === 'suspended', permissions: actor === 'writeOnly' ? [writePermission] : undefined,
	} : null);
	expect(expected.status).toBe(status);
	const response = await post('list', params, principal?.token ?? null);
	expect(response.status).toBe(status);
	expect(await response.json()).toEqual(json(expected.body));
});

test.each([{ limit: 0 }, { limit: 101 }, { reporterOrigin: 'all' }, { untilId: null }, { sinceDate: 1.5 }])(
	'matches list validation for %j', async input => {
		const expected = await source.call('list', input, { id: actors.root.id });
		const response = await post('list', input);
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual(expected.body);
	},
);

test('matches the note update, the pre-write audit snapshot, a repeated note and clearing the note', async () => {
	const reportId = reportIds[2];
	const actor = { id: actors.moderator.id, isModerator: true, permissions: [writePermission] };
	const original = await repository.findOneByOrFail({ id: reportId });
	const update = async (moderationNote: string, before: string) => {
		const input = { reportId, moderationNote };
		const expected = await source.call('update', input, actor);
		await source.drainAudit();
		expect(expected.status).toBe(204);
		const after = await repository.findOneByOrFail({ id: reportId });
		expect(after).toEqual({ ...original, moderationNote });
		const toLog = { type: 'updateAbuseReportNote', userId: actor.id };
		const upstreamAudit = (await logs.findBy(toLog)).map(log => log.info);
		await logs.delete(toLog);
		await repository.update(reportId, { moderationNote: before });

		const response = await post('update', input, actors.writeOnly.token);
		expect(response.status).toBe(expected.status);
		await drainHttpAppWork(app);
		expect(await repository.findOneByOrFail({ id: reportId })).toEqual(after);
		expect((await logs.findBy(toLog)).map(log => log.info)).toEqual(upstreamAudit);
		expect(upstreamAudit).toEqual(before === moderationNote ? [] : [{
			reportId, before, after: moderationNote, report: { ...json(original), moderationNote: before },
		}]);
		await logs.delete(toLog);
	};
	await update('Reviewed', 'before');
	await update('Reviewed', 'Reviewed');
	await update('', 'Reviewed');
});

test('matches a missing row, missing note, invalid note and scope denial without writing a log', async () => {
	const reportId = reportIds[4];
	const missing = actors.ordinary.id;
	const row = await repository.findOneByOrFail({ id: reportId });
	for (const { input, token, permissions, status } of [
		{ input: { reportId: missing }, token: actors.writeOnly.token, permissions: [writePermission], status: 404 },
		{ input: { reportId }, token: actors.writeOnly.token, permissions: [writePermission], status: 500 },
		{ input: { reportId, moderationNote: 'a'.repeat(8193) }, token: actors.writeOnly.token, permissions: [writePermission], status: 500 },
		{ input: { reportId, moderationNote: null }, token: actors.writeOnly.token, permissions: [writePermission], status: 400 },
		{ input: { reportId, moderationNote: 'unauthorized' }, token: actors.readOnly.token, permissions: [readPermission], status: 403 },
		{ input: { reportId, moderationNote: 'unauthorized' }, token: actors.wrongWrite.token, permissions: ['write:admin:abuse-user-reports'], status: 403 },
	]) {
		const expected = await source.call('update', input, { id: actors.moderator.id, isModerator: true, permissions });
		expect(expected.status).toBe(status);
		const response = await post('update', input, token);
		expect(response.status).toBe(status);
		const body = await response.json();
		if (status === 500) {
			expect(body.error).toMatchObject({ code: 'INTERNAL_ERROR', info: { e: { code: expected.diagnostic } } });
		} else {
			expect(body).toEqual(expected.body);
		}
	}
	await drainHttpAppWork(app);
	expect(await repository.findOneByOrFail({ id: reportId })).toEqual(row);
	expect(await logs.countBy({ type: 'updateAbuseReportNote' })).toBe(0);
});

test('source and HTTP audit IDs use the time after a blocked note update', async () => {
	const db = resources.dataSource;
	const reportId = reportIds[6];
	const where = { type: 'updateAbuseReportNote', userId: actors.moderator.id };
	const ids = createIdCodec(database.config.id);
	const runs = [
		async () => {
			const result = await source.call('update', { reportId, moderationNote: 'Source note' }, { id: actors.moderator.id, isModerator: true });
			expect(result.status).toBe(204);
			await source.drainAudit();
		},
		async () => {
			const result = await post('update', { reportId, moderationNote: 'HTTP note' }, actors.moderator.token);
			expect(result.status).toBe(204);
			await drainHttpAppWork(app);
		},
	];

	for (const update of runs) {
		const lock = db.createQueryRunner();
		await lock.startTransaction();
		const [{ pid }] = await lock.query('SELECT pg_backend_pid() AS pid');
		await lock.manager.getRepository(MiAbuseUserReport).createQueryBuilder('report')
			.setLock('pessimistic_write').where({ id: reportId }).getOneOrFail();

		const pending = update();
		let sinceDate: number;
		try {
			await vi.waitFor(async () => {
				const blocked = await db.query('SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [pid]);
				expect(blocked).toHaveLength(1);
			});
			expect(await logs.countBy(where)).toBe(0);
			sinceDate = Date.now() + 1;
			await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(sinceDate), { interval: 1 });
		} finally {
			await lock.rollbackTransaction();
			await lock.release();
			await pending;
		}

		const saved = await logs.findOneByOrFail(where);
		expect(ids.createdAtFromId(saved.id)).toBeGreaterThan(sinceDate);
		const response = await fetch(`${url}/admin/show-moderation-logs`, {
			method: 'POST', headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ i: actors.root.token, type: where.type, sinceDate }),
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject([{ id: saved.id }]);
		await logs.delete(where);
	}
});

test.each(['changed', 'deleted'] as const)('matches source when the report is %s between reads', async operation => {
	const db = resources.dataSource;
	const reportId = reportIds[7];
	const actorId = actors.moderator.id;
	const original = await repository.findOneByOrFail({ id: reportId });
	const where = { type: 'updateAbuseReportNote', userId: actorId };
	const input = { reportId, moderationNote: 'New note' };
	let armed = false;
	const subscriber = {
		listenTo: () => MiAbuseUserReport,
		async afterLoad(row: MiAbuseUserReport) {
			if (armed && row.id === reportId) {
				armed = false;
				if (operation === 'changed') {
					await repository.update(reportId, { moderationNote: 'Concurrent note' });
				} else {
					await repository.delete(reportId);
				}
			}
		},
	};

	async function observe<T>(update: () => Promise<T>) {
		armed = true;
		db.subscribers.push(subscriber);
		try {
			const result = await update();
			expect(armed).toBe(false);
			return { result, saved: await repository.findOneBy({ id: reportId }), audit: (await logs.findBy(where)).map(log => log.info) };
		} finally {
			db.subscribers.splice(db.subscribers.indexOf(subscriber), 1);
			await logs.delete(where);
			if (operation === 'changed') {
				await repository.update(reportId, { moderationNote: original.moderationNote });
			} else {
				await repository.insert(original);
			}
		}
	}

	const pinned = await observe(async () => {
		const result = await source.call('update', input, { id: actorId, isModerator: true });
		await source.drainAudit();
		return result;
	});
	const actual = await observe(async () => {
		const response = await post('update', input, actors.moderator.token);
		await drainHttpAppWork(app);
		return response;
	});
	expect(actual.result.status).toBe(pinned.result.status);
	expect(actual.saved).toEqual(pinned.saved);
	expect(actual.audit).toEqual(pinned.audit);
	if (operation === 'changed') {
		expect(actual.result.status).toBe(204);
		expect(actual.audit).toEqual([{
			reportId, before: 'Concurrent note', after: 'New note', report: { ...json(original), moderationNote: 'Concurrent note' },
		}]);
	} else {
		expect(actual.result.status).toBe(500);
		expect(await actual.result.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR', info: { e: { code: pinned.result.diagnostic } } } });
		expect(actual.saved).toBeNull();
		expect(actual.audit).toEqual([]);
	}
});

test('keeps a saved note when its detached audit insert fails', async () => {
	const db = resources.dataSource;
	const reportId = reportIds[5];
	await db.query(`ALTER TABLE moderation_log ADD CONSTRAINT test_no_report_audit CHECK ("type" != 'updateAbuseReportNote')`);
	try {
		const response = await post('update', { reportId, moderationNote: 'Saved before audit failure' }, actors.moderator.token);
		expect(response.status).toBe(204);
		await drainHttpAppWork(app);
		expect(await repository.findOneByOrFail({ id: reportId })).toMatchObject({ moderationNote: 'Saved before audit failure' });
		expect(await logs.countBy({ type: 'updateAbuseReportNote' })).toBe(0);
	} finally {
		await db.query('ALTER TABLE moderation_log DROP CONSTRAINT test_no_report_audit');
	}
});

test.each([
	{ label: 'local and Flag facts', fails: false },
	{ label: 'foreign key failure in the second entry', fails: true },
])('matches source batch save for $label', async ({ fails }) => {
	const ids = ['savefirst', 'savesecond', 'savethird'];
	const facts = fails ? [localFact, { ...flagFact, targetUserId: 'missing' }, flagFact] : [localFact, flagFact];
	const readRows = () => repository.createQueryBuilder('report').where('report.id IN (:...ids)', { ids }).orderBy('report.id', 'ASC').getMany();
	const reset = () => {
		queuedIds = [...ids];
		consumedIds = [];
	};
	source.notifications.length = 0;
	reset();
	const sourceResult = source.save(facts);
	if (fails) {
		await expect(sourceResult).rejects.toMatchObject({ code: '23503' });
	} else {
		await sourceResult;
	}
	const expected = await readRows();
	expect(consumedIds).toEqual(ids.slice(0, facts.length));
	expect(source.notifications).toEqual(fails ? [] : ['adminStream', 'systemWebhook', 'mail']);
	await repository.delete(ids);

	reset();
	const result = writer.save(facts);
	if (fails) {
		await expect(result).rejects.toMatchObject({ code: '23503' });
	} else {
		expect(await result).toEqual(expected);
	}
	expect(consumedIds).toEqual(ids.slice(0, facts.length));
	expect(await readRows()).toEqual(expected);
	expect(expected.map(row => row.id)).toEqual(ids.slice(0, fails ? 1 : 2));
	expect(expected[0]).toMatchObject({ ...localFact, resolved: false, resolvedAs: null, forwarded: false, moderationNote: '', assigneeId: null });
	await repository.delete(ids);
});
