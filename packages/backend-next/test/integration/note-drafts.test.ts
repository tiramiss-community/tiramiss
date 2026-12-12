/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { Queue } from 'bullmq';
import { MiAccessToken, MiBlocking, MiChannel, MiDriveFile, MiEmoji, MiFollowing, MiMeta, MiNote, MiNoteDraft, MiUser } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createLogger } from '../../src/platform/logger.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { assertMigrationsApplied } from '../../src/platform/database/check-migrations.js';
import { assertSchemaMatches } from '../../src/platform/database/check-schema.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createTestDatabase } from '../helpers/database.js';
import { deferred } from '../helpers/remote-peer.js';
import corpus from '../../../../docs/superpowers/compatibility/note-drafts/corpus.json' with { type: 'json' };
import observed from '../../../../docs/superpowers/compatibility/note-drafts/observations.json' with { type: 'json' };
import type { Server } from 'node:http';
import type { DraftOperation } from '../../src/modules/note-draft/public.js';

interface Scenario {
	name: string;
	following?: boolean;
	blocking?: boolean;
	draftLimit?: number;
	scheduledLimit?: number;
	steps: { op: DraftOperation; input?: Record<string, unknown>; user?: 'other'; fail?: 'clear' | 'schedule' | 'insert' }[];
}

type RecordedDraft = Record<string, unknown> & { id: string; createdAt: string };
interface RecordedStep {
	result?: number | { createdDraft?: RecordedDraft; updatedDraft?: RecordedDraft };
	error?: { code: string; id?: string; message?: string };
	events: string[];
	queueFailed: boolean;
	rows: (Record<string, unknown> & { id: string; scheduledAt: string | null })[];
	jobs: { data: { noteDraftId: string }; opts: { delay: number; removeOnComplete: object; removeOnFail: object } }[];
}

const codec = createIdCodec('aidx');
const viewerToken = 'viewerdrafttoken';
const otherToken = 'otherdrafttoken1';
const readToken = 'readdrafttoken123';
const writeToken = 'writedrafttoken123';
const queueName = 'postScheduledNote';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let queue: Queue<{ noteDraftId: string }>;
let url: string;

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('note-drafts-test', () => {}));
	const db = resources.dataSource;
	await db.getRepository(MiUser).insert([
		{ id: 'viewer', username: 'viewer', usernameLower: 'viewer', token: viewerToken },
		{ id: 'other', username: 'other', usernameLower: 'other', token: otherToken },
		{ id: 'author', username: 'author', usernameLower: 'author' },
	]);
	await db.getRepository(MiAccessToken).insert([
		{ id: 'readtoken', userId: 'viewer', token: readToken, hash: readToken, permission: ['read:account'] },
		{ id: 'writetoken', userId: 'viewer', token: writeToken, hash: writeToken, permission: ['write:account'] },
	]);
	await db.getRepository(MiChannel).insert(Object.values(observed.fixtures.channels));
	await db.getRepository(MiNote).insert(Object.values(observed.fixtures.notes) as Partial<MiNote>[]);
	await db.getRepository(MiDriveFile).insert(Object.entries(observed.fixtures.fileOwners).map(([id, userId]) => ({
		id, userId, name: id, md5: '0'.repeat(32), type: 'image/png', size: 1, storedInternal: false, url: `https://example.test/${id}`,
	})));
	queue = new Queue(queueName, baseQueueOptions(database.config.redisForJobQueue, queueName, 5000));
	await queue.waitUntilReady();
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
	if (server) {
		await closeHttp(server);
		await drainHttpAppWork(app);
	}
	await queue?.close();
	await resources?.close();
	await database?.close();
});

function request(op: DraftOperation, input: object = {}, token: string | null = viewerToken, options: { signal?: AbortSignal; ip?: string } = {}) {
	return fetch(`${url}/api/notes/drafts/${op}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(options.ip ? { 'X-Forwarded-For': options.ip } : {}) },
		body: JSON.stringify(input), signal: options.signal,
	});
}

function projectDraft(view: Record<string, unknown>) {
	const normalized = { ...view, user: { id: (view.user as { id: string }).id } };
	const notes = view as { reply?: { id: string; clippedCount?: number }; renote?: { id: string; clippedCount?: number } };
	return {
		...normalized,
		files: (view.files as { id: string; userId: string }[]).map(({ id, userId }) => ({ id, userId })),
		...(notes.reply ? { reply: { id: notes.reply.id, clippedCount: notes.reply.clippedCount } } : {}),
		...(notes.renote ? { renote: { id: notes.renote.id, clippedCount: notes.renote.clippedCount } } : {}),
	};
}

for (const [index, item] of (corpus.cases as Scenario[]).entries()) {
	test(`pinned drafts and scheduling: ${item.name}`, async () => {
		const db = resources.dataSource;
		const expected = observed.cases[index];
		const draftRows = db.getRepository(MiNoteDraft);
		await draftRows.clear();
		await queue.drain(true);
		await db.getRepository(MiFollowing).delete({ id: 'draftfollowing' });
		await db.getRepository(MiBlocking).delete({ id: 'draftblocking' });
		await db.getRepository(MiMeta).upsert({
			id: 'x', policies: { noteDraftLimit: item.draftLimit ?? 10, scheduledNoteLimit: item.scheduledLimit ?? 1 } as never,
		}, ['id']);
		if (item.following) {
			await db.getRepository(MiFollowing).insert({ id: 'draftfollowing', followerId: 'viewer', followeeId: 'author' });
		}
		if (item.blocking) {
			await db.getRepository(MiBlocking).insert({ id: 'draftblocking', blockerId: 'author', blockeeId: 'viewer' });
		}

		const known = new Map<string, string>();
		const realIds = new Map<string, string>();
		for (const [stepIndex, step] of item.steps.entries()) {
			const outcome: RecordedStep = expected.steps[stepIndex];
			const input = { ...step.input };
			if (input.draftId === '$last' || input.draftId === '$first') {
				input.draftId = input.draftId === '$last' ? [...known.keys()].at(-1) : known.keys().next().value;
			}
			const schedule = resources.scheduledNotes.schedule.bind(resources.scheduledNotes);
			const clear = resources.scheduledNotes.clear.bind(resources.scheduledNotes);
			const starts: string[] = [];
			const committed: (number | null | undefined)[] = [];
			const errorSpy = vi.spyOn(resources.logger, 'error');
			const addSpy = vi.spyOn(resources.scheduledNotes, 'schedule').mockImplementation(async (id, at) => {
				starts.push('add');
				committed.push((await draftRows.findOneBy({ id }))?.scheduledAt?.getTime());
				if (step.fail === 'schedule') {
					throw Error('add unavailable');
				}
				await schedule(id, at);
			});
			const clearSpy = vi.spyOn(resources.scheduledNotes, 'clear').mockImplementation(async id => {
				starts.push('clear');
				const row = await draftRows.findOneBy({ id });
				committed.push(row ? row.scheduledAt?.getTime() ?? null : undefined);
				if (step.fail === 'clear') {
					throw Error('remove unavailable');
				}
				await clear(id);
			});
			let result: Response;
			let queueFailed: boolean;
			let rejectInsert = false;
			try {
				if (step.fail === 'insert') {
					await db.query('ALTER TABLE note_draft ADD CONSTRAINT reject_draft_insert CHECK (false) NOT VALID');
					rejectInsert = true;
				}
				result = await request(step.op, input, step.user === 'other' ? otherToken : viewerToken);
				await drainHttpAppWork(app);
				queueFailed = errorSpy.mock.calls.some(([event]) => event === 'note-draft.schedule-failed');
			} finally {
				errorSpy.mockRestore();
				addSpy.mockRestore();
				clearSpy.mockRestore();
				if (rejectInsert) {
					await db.query('ALTER TABLE note_draft DROP CONSTRAINT reject_draft_insert');
				}
			}
			expect(queueFailed).toBe(outcome.queueFailed);
			if (outcome.error) {
				expect(result.status).toBe(outcome.error.code === 'INTERNAL_ERROR' ? 500 : 400);
				expect((await result.json()).error).toMatchObject(outcome.error);
			} else if (outcome.result === undefined) {
				expect(result.status).toBe(204);
			} else {
				expect(result.status).toBe(200);
				const body = await result.json();
				if (typeof outcome.result === 'number') {
					expect(body).toBe(outcome.result);
				} else {
					const key = step.op === 'create' ? 'createdDraft' : 'updatedDraft';
					const view = body[key];
					const frozen = outcome.result[key]!;
					expect(view.createdAt).toBe(new Date(codec.createdAtFromId(view.id)).toISOString());
					if (step.op === 'create') {
						known.set(view.id, frozen.id);
						realIds.set(frozen.id, view.id);
					}
					expect({ ...projectDraft(view), id: known.get(view.id), createdAt: frozen.createdAt }).toEqual(frozen);
				}
			}
			expect(starts).toEqual(outcome.events.filter(event => event === 'add' || event === 'clear'));
			const changedId = outcome.result && typeof outcome.result === 'object'
				? (outcome.result.createdDraft ?? outcome.result.updatedDraft)?.id : undefined;
			const changed = outcome.rows.find(row => row.id === changedId);
			expect(committed).toEqual(starts.map(() => changed?.scheduledAt ? Date.parse(changed.scheduledAt) : changed ? null : undefined));

			const actualRows = (await draftRows.find()).map(row => ({ ...JSON.parse(JSON.stringify(row)), id: known.get(row.id) }));
			expect(actualRows.sort((a, b) => a.id.localeCompare(b.id))).toEqual(outcome.rows);
			const actualJobs = await queue.getJobs(['delayed', 'waiting', 'active']);
			expect(actualJobs).toHaveLength(outcome.jobs.length);
			for (const expectedJob of outcome.jobs) {
				const id = realIds.get(expectedJob.data.noteDraftId);
				const job = actualJobs.find(job => job.data.noteDraftId === id)!;
				expect(job.name).toBe(id);
				expect(job.id).toMatch(/^\d+$/);
				expect(job.data).toEqual({ noteDraftId: id });
				expect(job.opts.jobId).toBeUndefined();
				expect(job.opts.removeOnComplete).toEqual(expectedJob.opts.removeOnComplete);
				expect(job.opts.removeOnFail).toEqual(expectedJob.opts.removeOnFail);
				expect(Math.abs(job.timestamp + job.delay - (corpus.now + expectedJob.opts.delay))).toBeLessThan(1000);
			}
		}
	});
}

test('all draft operations enforce the pinned scopes, suspension and moved order', async () => {
	for (const op of ['create', 'update', 'delete', 'count'] as const) {
		expect(observed.access[op]).toMatchObject({ requireCredential: true, prohibitMoved: true, kind: op === 'count' ? 'read:account' : 'write:account' });
		expect((await request(op, {}, null)).status).toBe(401);
		const deniedToken = op === 'count' ? writeToken : readToken;
		const permission = await request(op, {}, deniedToken);
		expect(permission.status).toBe(403);
		expect((await permission.json()).error.code).toBe('PERMISSION_DENIED');
	}
	const users = resources.dataSource.getRepository(MiUser);
	try {
		await users.update('viewer', { isSuspended: true, movedToUri: 'https://elsewhere.test/users/moved' });
		expect((await (await request('create', {}, readToken)).json()).error.code).toBe('YOUR_ACCOUNT_SUSPENDED');
		await users.update('viewer', { isSuspended: false });
		const moved = await request('create', {}, readToken);
		expect(moved.status).toBe(403);
		expect((await moved.json()).error.code).toBe('YOUR_ACCOUNT_MOVED');
	} finally {
		await users.update('viewer', { isSuspended: false, movedToUri: null });
	}
	expect((await request('count', {}, readToken)).status).toBe(200);
	expect((await request('create', {}, writeToken)).status).toBe(200);
});

test('HTTP responds while a reservation write is pending and the drain waits for it', async () => {
	const at = Date.now() + 60000;
	const gate = deferred();
	const schedule = resources.scheduledNotes.schedule.bind(resources.scheduledNotes);
	const spy = vi.spyOn(resources.scheduledNotes, 'schedule').mockImplementation(async (id, date) => {
		await gate.promise;
		await schedule(id, date);
	});
	let drained = false;
	let idle: Promise<void> | undefined;
	try {
		const response = await request('create', { scheduledAt: at, isActuallyScheduled: true }, viewerToken, { signal: AbortSignal.timeout(5000) });
		expect(response.status).toBe(200);
		const { createdDraft } = await response.json();
		expect(await resources.dataSource.getRepository(MiNoteDraft).findOneBy({ id: createdDraft.id })).toMatchObject({ scheduledAt: new Date(at) });
		expect(await queue.getDelayed()).toHaveLength(0);
		idle = drainHttpAppWork(app).then(() => {
			drained = true;
		});
		await new Promise(resolve => setImmediate(resolve));
		expect(drained).toBe(false);
	} finally {
		gate.resolve();
		await idle;
		await drainHttpAppWork(app);
		spy.mockRestore();
	}
	expect(await queue.getDelayed()).toHaveLength(1);
});

test('editing an inherited draft preserves gone references and renders them as absent', async () => {
	const id = codec.newId();
	await resources.dataSource.getRepository(MiNoteDraft).insert({
		id, userId: 'other', visibility: 'public', pollMultiple: false,
		replyId: 'gonereply', renoteId: 'gonerenote', channelId: 'gonechannel', fileIds: ['gonefile'],
	});
	const response = await request('update', { draftId: id, text: 'edited' }, otherToken);
	expect(response.status).toBe(200);
	const { updatedDraft } = await response.json();
	expect(updatedDraft).toMatchObject({
		id, text: 'edited', replyId: 'gonereply', reply: null, renoteId: 'gonerenote', renote: null,
		channelId: 'gonechannel', fileIds: ['gonefile'], files: [],
	});
	expect(updatedDraft).not.toHaveProperty('channel');
});

test('production charges independent hourly creation and update limits before scope or input checks', async () => {
	const meta = resources.dataSource.getRepository(MiMeta);
	await meta.update('x', { policies: { rateLimitFactor: 300 } as never });
	let limitedServer: Server | undefined;
	const previous = url;
	try {
		vi.stubEnv('NODE_ENV', 'production');
		limitedServer = await listenHttp(createBackendHttpApp(resources, database.config), { port: 0 });
		url = `http://127.0.0.1:${(limitedServer.address() as { port: number }).port}`;
		expect((await request('create', {}, readToken)).status).toBe(403);
		expect((await request('update', {})).status).toBe(400);
		for (const op of ['create', 'update'] as const) {
			const denied = await request(op, {});
			expect(denied.status).toBe(429);
			expect(Number(denied.headers.get('retry-after'))).toBeGreaterThan(0);
			expect((await denied.json()).error).toMatchObject({ code: 'RATE_LIMIT_EXCEEDED', info: { total: 1 } });
		}
		expect((await request('count')).status).toBe(200);
	} finally {
		vi.unstubAllEnvs();
		url = previous;
		if (limitedServer) {
			await closeHttp(limitedServer);
		}
		await meta.update('x', { policies: {} });
	}
});

test('production charges anonymous create and update against independent IP quotas before credential denial', async () => {
	const previous = url;
	const ip = '198.51.100.12';
	const max = observed.access.create.limit!.max;
	expect(observed.access.update.limit!.max).toBe(max);
	vi.stubEnv('NODE_ENV', 'production');
	try {
		for (const configured of [true, false]) {
			const guestApp = createBackendHttpApp(resources, { ...database.config, trustProxy: true, enableIpRateLimit: configured });
			const guestServer = await listenHttp(guestApp, { port: 0 });
			url = `http://127.0.0.1:${(guestServer.address() as { port: number }).port}`;
			try {
				for (const operation of ['create', 'update'] as const) {
					if (configured) {
						for (let i = 0; i < max; i++) {
							expect((await request(operation, {}, null, { ip })).status).toBe(401);
						}
					}
					const denied = await request(operation, {}, null, { ip });
					expect(denied.status).toBe(configured ? 429 : 401);
					expect((await denied.json()).error.code).toBe(configured ? 'RATE_LIMIT_EXCEEDED' : 'CREDENTIAL_REQUIRED');
				}
				expect((await request('create', {}, null, { ip: '198.51.100.13' })).status).toBe(401);
				expect((await request('delete', {}, null, { ip })).status).toBe(401);
				expect((await request('count', {}, null, { ip })).status).toBe(401);
			} finally {
				await closeHttp(guestServer);
			}
		}
	} finally {
		vi.unstubAllEnvs();
		url = previous;
	}
});

test('upstream migration history and registered draft schema match', async () => {
	await assertMigrationsApplied(database.config.database);
	await assertSchemaMatches(database.config.database);
});

test('listing saved drafts uses the pinned page selection, credential checks and rendering', async () => {
	const db = resources.dataSource;
	const drafts = db.getRepository(MiNoteDraft);
	await drafts.clear();
	await queue.drain(true);

	const time = 1700000000000;
	const ids = Array.from({ length: 105 }, (_, index) => codec.newId(time + index * 100));
	const foreignId = codec.newId(time + 10450);
	const at = corpus.now + 120000;
	await drafts.insert(ids.map((id, index) => ({
		id, userId: 'viewer', text: `draft ${index}`, visibility: 'public', pollMultiple: false,
		scheduledAt: index >= 103 ? new Date(at) : null,
		isActuallyScheduled: index === 104,
		...(index === 104 ? {
			fileIds: ['fileb', 'gonefile', 'filea'], replyId: 'publicnote', renoteId: 'quoted', channelId: 'openchannel',
			hasPoll: true, pollChoices: ['yes', 'no'], pollMultiple: true, pollExpiresAt: new Date(at),
		} : {}),
		...(index === 103 ? { fileIds: ['gonefile'], replyId: 'gonereply', renoteId: 'gonerenote', channelId: 'gonechannel' } : {}),
	})));
	await drafts.insert({ id: foreignId, userId: 'other', visibility: 'public', pollMultiple: false, isActuallyScheduled: true });

	// A draft created through the public API is immediately available to the owner.
	const saved = await request('create', { text: 'saved through HTTP' }, otherToken);
	expect(saved.status).toBe(200);
	const { createdDraft } = await saved.json();
	expect(await drafts.findOneBy({ id: createdDraft.id })).toMatchObject({ userId: 'other', text: 'saved through HTTP' });

	const cases = [
		{ input: {}, ids: ids.slice(-30).reverse() },
		{ input: { userId: 'other', limit: 1 }, ids: [ids[104]] },
		{ input: { limit: 100 }, ids: ids.slice(-100).reverse() },
		{ input: { scheduled: true }, ids: [ids[104]] },
		{ input: { scheduled: false, limit: 1 }, ids: [ids[103]] },
		{ input: { scheduled: null, limit: 2 }, ids: [ids[104], ids[103]] },
		{ input: { sinceId: ids[102] }, ids: [ids[103], ids[104]] },
		{ input: { untilId: ids[2] }, ids: [ids[1], ids[0]] },
		{ input: { sinceId: ids[0], untilId: ids[3] }, ids: [ids[2], ids[1]] },
		{ input: { sinceId: ids[3], untilId: ids[0] }, ids: [] },
		{ input: { sinceId: foreignId }, ids: [] },
		{ input: { sinceDate: time + 10250 }, ids: [ids[103], ids[104]] },
		{ input: { untilDate: time + 150 }, ids: [ids[1], ids[0]] },
		{ input: { sinceDate: time + 50, untilDate: time + 250 }, ids: [ids[2], ids[1]] },
		{ input: { sinceDate: 0, untilDate: 0, limit: 1 }, ids: [ids[104]] },
		{ input: { sinceId: ids[102], untilDate: time + 50 }, ids: [ids[103], ids[104]] },
		{ input: { untilId: ids[2], sinceDate: time + 10250 }, ids: [ids[1], ids[0]] },
		{ input: {}, token: otherToken, actor: { id: 'other' }, ids: [createdDraft.id, foreignId] },
		{ input: { sinceId: createdDraft.id }, token: otherToken, actor: { id: 'other' }, ids: [] },
		{ input: { limit: 0 }, error: 'INVALID_PARAM', status: 400 },
		{ input: { limit: 101 }, error: 'INVALID_PARAM', status: 400 },
		{ input: { sinceId: 'invalid-id' }, error: 'INVALID_PARAM', status: 400 },
		{ input: { sinceDate: 0.5 }, error: 'INVALID_PARAM', status: 400 },
		{ input: { scheduled: 'true' }, error: 'INVALID_PARAM', status: 400 },
		{ input: { scheduled: false }, token: readToken, permission: ['read:account'], ids: ids.slice(0, -1).slice(-30).reverse() },
		{ input: { limit: 0 }, token: null, actor: null, error: 'CREDENTIAL_REQUIRED', status: 401 },
		{ input: { limit: 0 }, token: writeToken, permission: ['write:account'], error: 'PERMISSION_DENIED', status: 403 },
		{ input: { limit: 0 }, token: writeToken, permission: ['write:account'],
			actor: { id: 'viewer', movedToUri: 'https://elsewhere.test/users/moved' }, error: 'YOUR_ACCOUNT_MOVED', status: 403 },
		{ input: { limit: 0 }, token: writeToken, permission: ['write:account'],
			actor: { id: 'viewer', movedToUri: 'https://elsewhere.test/users/moved', isSuspended: true }, error: 'YOUR_ACCOUNT_SUSPENDED', status: 403 },
	];

	const actual = [];
	const users = db.getRepository(MiUser);
	const inherited = await drafts.find({ order: { id: 'ASC' } });
	try {
		for (const scenario of cases) {
			const { actor, input, token } = scenario;
			if (actor?.movedToUri) {
				await users.update('viewer', { movedToUri: actor.movedToUri, isSuspended: actor.isSuspended ?? false });
			}
			const response = await request('list', input, token);
			expect(response.status, JSON.stringify(scenario)).toBe(scenario.status ?? 200);
			const body = await response.json();
			if (scenario.error) {
				expect(body.error.code).toBe(scenario.error);
				const challenge = response.headers.get('www-authenticate');
				actual.push({ status: response.status, headers: challenge === null ? {} : { 'www-authenticate': challenge }, body });
			} else {
				expect(body.map((draft: RecordedDraft) => draft.id), JSON.stringify(scenario)).toEqual(scenario.ids);
				actual.push({ status: response.status, body: body.map(projectDraft) });
			}
		}
	} finally {
		await users.update('viewer', { isSuspended: false, movedToUri: null });
	}

	const details = actual[5].body;
	expect(details[0]).toMatchObject({
		id: ids[104], scheduledAt: at, isActuallyScheduled: true, user: { id: 'viewer' },
		fileIds: ['fileb', 'gonefile', 'filea'], files: [{ id: 'fileb', userId: 'viewer' }, { id: 'filea', userId: 'viewer' }],
		reply: { id: 'publicnote' }, renote: { id: 'quoted', clippedCount: 0 },
		channel: { id: 'openchannel' }, poll: { choices: ['yes', 'no'], multiple: true, expiresAt: new Date(at).toISOString(), expiredAfter: null },
	});
	expect(details[0].reply.clippedCount).toBeUndefined();
	expect(details[1]).toMatchObject({
		id: ids[103], scheduledAt: at, isActuallyScheduled: false, files: [], fileIds: ['gonefile'],
		replyId: 'gonereply', reply: null, renoteId: 'gonerenote', renote: null, channelId: 'gonechannel',
	});
	expect(details[1]).not.toHaveProperty('channel');

	if (process.env.BACKEND_NEXT_COMPARE_DRAFT_LIST === '1') {
		const script = fileURLToPath(new URL('../../../../docs/superpowers/compatibility/note-drafts/list-source-probe.mjs', import.meta.url));
		const compared = JSON.parse(execFileSync(process.execPath, [script], {
			input: JSON.stringify({
				config: database.config.database,
				cases: cases.map(({ input, actor = { id: 'viewer' }, permission }) => ({ input, actor, permission })),
			}),
			encoding: 'utf8',
		}));
		expect(compared.revision).toBe(observed.pin);
		expect(compared.results).toEqual(JSON.parse(JSON.stringify(actual)));
	}

	expect(await drafts.find({ order: { id: 'ASC' } })).toEqual(inherited);
	expect(await queue.getDelayed()).toEqual([]);
});

test('returns 100 drafts whose Renote chains reference more than 65,535 distinct attachments and emojis', async () => {
	const db = resources.dataSource;
	const drafts = db.getRepository(MiNoteDraft);
	await drafts.clear();

	const pageSize = 100;
	const depth = 41;
	const attachmentCount = 16;
	const host = 'wide.test';
	const remoteAuthor = 'wideauthor';
	await db.getRepository(MiUser).insert({ id: remoteAuthor, username: 'wide', usernameLower: 'wide', host });
	await db.getRepository(MiEmoji).insert({ id: 'wideemoji', name: 'wave0', host: 'emoji0.test', originalUrl: 'https://emoji0.test/wave0.png' });

	const noteIds = Array.from({ length: pageSize * depth }, (_, index) => `widenote${index}`);
	const draftRows = [];
	for (const start of Array.from({ length: pageSize }, (_, row) => row * depth)) {
		const chain = noteIds.slice(start, start + depth);
		await db.getRepository(MiNote).insert(chain.map((id, index) => {
			const references = Array.from({ length: attachmentCount }, (_, offset) => (start + index) * attachmentCount + offset);
			return {
				id, userId: remoteAuthor, userHost: host, visibility: 'public', text: 'quote',
				renoteId: index > 0 ? chain[index - 1] : null,
				renoteUserId: index > 0 ? remoteAuthor : null,
				fileIds: references.map(ref => ref === 0 ? 'filea' : `widefile${ref}`),
				emojis: references.map(ref => `wave${ref}@emoji${ref}.test`),
			};
		}));
		draftRows.push({
			id: codec.newId(1700000000000 + start), userId: 'viewer', visibility: 'public' as const,
			pollMultiple: false, renoteId: chain[depth - 1],
		});
	}
	await drafts.insert(draftRows);

	const response = await request('list', { limit: pageSize });
	expect(response.status).toBe(200);
	const page = await response.json();
	expect(page.map((row: { id: string }) => row.id)).toEqual(draftRows.map(row => row.id).reverse());

	for (const [index, row] of page.entries()) {
		const start = (pageSize - 1 - index) * depth;
		let note = row.renote;
		for (let level = depth - 1; level >= 0; level--) {
			expect(note.id).toBe(noteIds[start + level]);
			expect(note.fileIds).toHaveLength(attachmentCount);
			if (start + level === 0) {
				expect(note.files).toMatchObject([{ id: 'filea' }]);
				expect(note.emojis).toEqual({ 'wave0@emoji0.test': 'https://emoji0.test/wave0.png' });
			}
			note = note.renote;
		}
	}
});
