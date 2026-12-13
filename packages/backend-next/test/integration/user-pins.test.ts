/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readFileSync } from 'node:fs';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { MiFollowing, MiNote, MiRole, MiRoleAssignment, MiUser, MiUserNotePining } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { createLogger } from '../../src/platform/logger.js';
import { createTestDatabase } from '../helpers/database.js';
import { seedRoleHttp } from '../helpers/role-http.js';

type Operation = 'pin' | 'unpin';
interface ComparisonCase {
	input: {
		operation?: Operation;
		initial?: string[];
		limit?: number;
		host?: string;
		missing?: boolean;
		note?: Partial<Pick<MiNote, 'visibility' | 'localOnly' | 'userId'>>;
		input?: object;
	};
	observation: {
		error?: 'INVALID_PARAM';
		response?: { error: { code: string; id: string; kind: string; message: string } } | { id: string; pinnedNoteIds: string[] };
		saved?: string[];
		activities?: { to: string }[];
	};
}
const observations = JSON.parse(readFileSync(new URL('../../../../docs/superpowers/compatibility/user-pins/observations.json', import.meta.url), 'utf8')) as { cases: Record<string, ComparisonCase> };
const comparable = Object.entries(observations.cases)
	.filter(([name]) => name !== 'parallel-over-limit' && name !== 'remove-before-commit');
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let fixtures: Awaited<ReturnType<typeof seedRoleHttp>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Awaited<ReturnType<typeof listenHttp>>;
let port: number;
let queue: Queue;
let noteId: string;
let otherId: string;

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('user-pins-test', () => {}));
	fixtures = await seedRoleHttp(resources.dataSource);
	await resources.dataSource.getRepository(MiUser).update(fixtures.actors.expired.id, { host: 'peer.test', uri: 'https://peer.test/users/remote' });
	await resources.dataSource.getRepository(MiFollowing).insert({
		id: fixtures.codec.newId(Date.now()), followerId: fixtures.actors.expired.id, followeeId: fixtures.actors.ordinary.id,
		followerHost: 'peer.test', followerInbox: 'https://peer.test/inbox/individual',
	});
	queue = new Queue('deliver', baseQueueOptions(database.config.redisForJobQueue, 'deliver', 5000));
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	port = (server.address() as { port: number }).port;
});

beforeEach(async () => {
	await drainHttpAppWork(app);
	await queue.drain(true);
	const source = resources.dataSource;
	await source.getRepository(MiUserNotePining).delete({ userId: fixtures.actors.ordinary.id });
	await source.getRepository(MiNote).delete({ userId: fixtures.actors.ordinary.id });
	await source.getRepository(MiUser).update(fixtures.actors.ordinary.id, { movedToUri: null, host: null, uri: null });
	noteId = fixtures.codec.newId(Date.now());
	otherId = fixtures.codec.newId(Date.now());
});

afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	await queue?.close();
	await resources?.close();
	await database?.close();
});

function request(operation: Operation, input: object, actor = 'ordinary') {
	return fetch(`http://127.0.0.1:${port}/api/i/${operation}`, {
		method: 'POST', headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ i: fixtures.actors[actor]?.token, ...input }),
	});
}

function rowIds() {
	return resources.dataSource.getRepository(MiUserNotePining)
		.find({ where: { userId: fixtures.actors.ordinary.id }, order: { id: 'DESC' } })
		.then(pins => pins.map(pin => pin.noteId));
}

async function seed(input: ComparisonCase['input']) {
	const source = resources.dataSource;
	const actor = fixtures.actors.ordinary.id;
	await source.query('UPDATE meta SET policies = $1 WHERE id = $2', [{ pinLimit: input.limit ?? 2 }, 'singleton']);
	if (input.host) {
		await source.getRepository(MiUser).update(actor, { host: input.host, uri: `https://${input.host}/users/ordinary` });
	}
	if (!input.missing) {
		await source.getRepository(MiNote).insert({
			id: noteId, text: 'subject', userId: input.note?.userId ? fixtures.actors.moderator.id : actor,
			userHost: input.host ?? null, visibility: input.note?.visibility ?? 'public', localOnly: input.note?.localOnly ?? false,
		});
	}
	await source.getRepository(MiNote).insert({ id: otherId, userId: actor, text: 'other subject', visibility: 'public', localOnly: true });
	for (const [index, id] of (input.initial ?? []).entries()) {
		await source.getRepository(MiUserNotePining).insert({
			id: fixtures.codec.newId(Date.now() - 1000 + index), userId: actor, noteId: id === 'note' ? noteId : otherId,
		});
	}
}

test.each(comparable)('real HTTP and PostgreSQL match fixed source %s', async (_name, { input, observation }) => {
	await seed(input);
	const response = await request(input.operation ?? 'pin', input.input ?? { noteId });
	const body = await response.json();
	if (observation.error) {
		expect(response.status).toBe(400);
		expect(body).toMatchObject({ error: { code: observation.error } });
		expect(await rowIds()).toEqual([]);
		return;
	}
	const expected = observation.response!;
	const normalizeIds = (ids: string[]) => ids.map(id => id === 'note' ? noteId : otherId);
	if ('error' in expected) {
		expect(response.status).toBe(400);
		expect(body).toEqual(expected);
	} else {
		expect(response.status, JSON.stringify(body)).toBe(200);
		expect(body).toEqual({
			id: fixtures.actors.ordinary.id,
			pinnedNoteIds: normalizeIds(expected.pinnedNoteIds),
			pinnedNotes: normalizeIds(expected.pinnedNoteIds).map(id => expect.objectContaining({ id })),
		});
	}
	expect(await rowIds()).toEqual(normalizeIds(observation.saved!));
	await drainHttpAppWork(app);
	const jobs = await queue.getJobs(['waiting']);
	expect(jobs.map(job => new URL(job.data.to).pathname)).toEqual(observation.activities!.filter(activity => activity.to === '/inbox/individual').map(activity => activity.to));
});

test('unrelated pin is preserved and successful add returns pins in descending row order', async () => {
	await seed({ initial: ['othernote'] });
	const result = await request('pin', { noteId });
	expect(result.status).toBe(200);
	expect(await result.json()).toMatchObject({ pinnedNoteIds: [noteId, otherId], pinnedNotes: [{ id: noteId }, { id: otherId }] });
	expect((await request('unpin', { noteId })).status).toBe(200);
	expect(await rowIds()).toEqual([otherId]);
});

test('pinLimit 300 supports 256 and 257 saved pins with full nested Note details', async () => {
	await seed({ limit: 300, note: { localOnly: true } });
	const source = resources.dataSource;
	const { actors, codec } = fixtures;
	const userId = actors.ordinary.id;
	const atMs = Date.now() - 10000;
	const notes = source.getRepository(MiNote);
	const existing = Array.from({ length: 255 }, (_, index) => ({
		id: codec.newId(atMs + index), userId, text: 'existing pin', visibility: 'public' as const, localOnly: true,
	}));
	await notes.insert(existing);
	await source.getRepository(MiUserNotePining).insert(existing.map((note, index) => ({
		id: codec.newId(atMs + index), userId, noteId: note.id,
	})));

	const replyId = codec.newId(atMs);
	const renoteId = codec.newId(atMs);
	await notes.insert({ id: replyId, userId, text: 'nested reply', visibility: 'public', localOnly: true });
	await notes.insert({ id: renoteId, userId, text: 'nested renote', visibility: 'public', localOnly: true, replyId });
	await notes.update(otherId, { renoteId });

	const expected = existing.map(note => note.id).reverse();
	for (const added of [noteId, otherId]) {
		expected.unshift(added);
		const response = await request('pin', { noteId: added });
		expect(await rowIds()).toEqual(expected);
		expect(response.status, await response.clone().text()).toBe(200);
		const body = await response.json() as { pinnedNoteIds: string[]; pinnedNotes: { id: string }[] };
		expect(body.pinnedNoteIds).toEqual(expected);
		expect(body.pinnedNotes.map(note => note.id)).toEqual(expected);
		if (added === otherId) {
			expect(body.pinnedNotes[0]).toMatchObject({ renote: { id: renoteId, reply: { id: replyId } } });
		}
	}
});

test('credential, moves and scope checks precede note lookup and unpin permits moved users', async () => {
	await seed({ initial: ['note'] });
	const source = resources.dataSource;
	const ordinary = fixtures.actors.ordinary.id;
	const cases = [
		['absent', 'CREDENTIAL_REQUIRED'],
		['invalid', 'AUTHENTICATION_FAILED'],
		['suspended', 'YOUR_ACCOUNT_SUSPENDED'],
		['ordinaryNoScope', 'PERMISSION_DENIED'],
	];
	for (const [actor, code] of cases) {
		for (const operation of ['pin', 'unpin'] as const) {
			expect(await (await request(operation, {}, actor)).json()).toMatchObject({ error: { code } });
		}
	}
	await source.getRepository(MiUser).update(ordinary, { movedToUri: 'https://elsewhere.test/users/moved' });
	expect(await (await request('pin', {}, 'ordinaryNoScope')).json()).toMatchObject({ error: { code: 'YOUR_ACCOUNT_MOVED' } });
	expect((await request('unpin', { noteId })).status).toBe(200);
	expect(await rowIds()).toEqual([]);
});

test('a role assignment supplies pinLimit and simultaneous distinct additions cannot exceed it', async () => {
	await seed({ limit: 0, note: { localOnly: true } });
	const source = resources.dataSource;
	const { roleId, actors, codec } = fixtures;
	await source.query('UPDATE role SET policies = $1 WHERE id = $2', [{ pinLimit: { priority: 2, useDefault: false, value: 1 } }, roleId]);
	await source.getRepository(MiRoleAssignment).insert({ id: codec.newId(Date.now()), roleId, userId: actors.ordinary.id });
	const lock = source.createQueryRunner();
	await lock.startTransaction();
	let concurrent: Promise<Response[]> | undefined;
	try {
		await lock.query('SELECT id FROM "user" WHERE id = $1 FOR NO KEY UPDATE', [actors.ordinary.id]);
		concurrent = Promise.all([request('pin', { noteId }), request('pin', { noteId: otherId })]);
		await vi.waitFor(async () => {
			const blocked = await source.query("SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%FOR NO KEY UPDATE%'");
			expect(blocked).toHaveLength(2);
		}, { timeout: 5000 });
		expect(await rowIds()).toEqual([]);
		await lock.commitTransaction();

		const results = await concurrent;
		expect(results.map(r => r.status).sort()).toEqual([200, 400]);
		expect(await results.find(r => r.status === 400)!.json()).toEqual(observations.cases['add-other-at-limit'].observation.response);
		expect(await rowIds()).toHaveLength(1);
	} finally {
		if (lock.isTransactionActive) {
			await lock.rollbackTransaction();
		}
		await concurrent;
		await lock.release();
		await source.getRepository(MiRoleAssignment).delete({ roleId });
		await source.getRepository(MiRole).update(roleId, { policies: {} });
	}
});

test('a role that expires while pin waits for the user lock cannot grant pinLimit', async () => {
	await seed({ limit: 0 });
	const source = resources.dataSource;
	const { roleId, actors, codec } = fixtures;
	const startedAt = Date.now();
	const expiresAt = new Date(startedAt + 60000);
	const assignmentId = codec.newId(startedAt);
	await source.query('UPDATE role SET policies = $1 WHERE id = $2', [{ pinLimit: { priority: 2, useDefault: false, value: 1 } }, roleId]);
	await source.getRepository(MiRoleAssignment).insert({ id: assignmentId, roleId, userId: actors.ordinary.id, expiresAt });
	const lock = source.createQueryRunner();
	await lock.startTransaction();
	const clock = vi.spyOn(Date, 'now').mockReturnValue(startedAt);
	let pending: Promise<Response> | undefined;
	try {
		await lock.query('SELECT id FROM "user" WHERE id = $1 FOR NO KEY UPDATE', [actors.ordinary.id]);
		pending = request('pin', { noteId });
		await vi.waitFor(async () => {
			const blocked = await source.query("SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%FOR NO KEY UPDATE%'");
			expect(blocked).toHaveLength(1);
		}, { timeout: 5000 });

		clock.mockReturnValue(expiresAt.getTime() + 1);
		await lock.commitTransaction();
		const response = await pending;
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual(observations.cases['add-zero-limit'].observation.response);
		expect(await rowIds()).toEqual([]);
		await drainHttpAppWork(app);
		expect(await queue.count()).toBe(0);
	} finally {
		clock.mockRestore();
		if (lock.isTransactionActive) {
			await lock.rollbackTransaction();
		}
		await pending;
		await lock.release();
		await source.getRepository(MiRoleAssignment).delete(assignmentId);
		await source.getRepository(MiRole).update(roleId, { policies: {} });
	}
});

test('unpin waits for a blocked DELETE and a failed DELETE saves the existing row and enqueues nothing', async () => {
	await seed({ initial: ['note'] });
	const source = resources.dataSource;
	const lock = source.createQueryRunner();
	await lock.startTransaction();
	let pending: Promise<Response> | undefined;
	try {
		await lock.query(`
			CREATE FUNCTION reject_pin_delete() RETURNS trigger LANGUAGE plpgsql AS
			$$ BEGIN RAISE EXCEPTION 'pin delete failed'; END; $$;
			CREATE TRIGGER reject_pin_delete BEFORE DELETE ON user_note_pining
			FOR EACH ROW EXECUTE FUNCTION reject_pin_delete()
		`);
		let responded = false;
		pending = request('unpin', { noteId }).then(response => {
			responded = true;
			return response;
		});
		await vi.waitFor(async () => {
			const blocked = await source.query(`SELECT pid FROM pg_stat_activity
				WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE 'DELETE FROM "user_note_pining"%'`);
			expect(blocked).toHaveLength(1);
		}, { timeout: 5000 });
		expect(responded).toBe(false);
		expect(await queue.count()).toBe(0);
		await lock.commitTransaction();
		expect((await pending).status).toBe(500);
		await drainHttpAppWork(app);
		expect(await rowIds()).toEqual([noteId]);
		expect(await queue.count()).toBe(0);
	} finally {
		if (lock.isTransactionActive) {
			await lock.rollbackTransaction();
		}
		await pending;
		await lock.release();
		await source.query('DROP TRIGGER IF EXISTS reject_pin_delete ON user_note_pining; DROP FUNCTION IF EXISTS reject_pin_delete()');
	}
});
