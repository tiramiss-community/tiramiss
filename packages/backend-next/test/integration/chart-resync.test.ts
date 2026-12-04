/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { serve } from '@hono/node-server';
import { Queue } from 'bullmq';
import { MiNote, MiUser } from 'backend-upstream/entities';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { startQueueWorkers } from '../../src/composition/queue-workers.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { noteChartSchemas } from '../../src/platform/database/chart/schema.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { createLogger } from '../../src/platform/logger.js';
import { createTestDatabase } from '../helpers/database.js';
import observations from '../../../../docs/superpowers/compatibility/chart-resync/source-observations.json' with { type: 'json' };

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let queue: Queue;
let stop: (() => Promise<void>) | undefined;
let app: ReturnType<typeof createBackendHttpApp>;
let server: ReturnType<typeof serve>;
let url: string;
const now = Date.UTC(2026, 11, 4, 23, 59);
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	vi.spyOn(Date, 'now').mockReturnValue(now);
	resources = await connectResources(database.config, createLogger('chart-resync-test', () => { }));
	queue = new Queue('system', baseQueueOptions(database.config.redisForJobQueue, 'system', 5000));
	await resources.dataSource.getRepository(MiUser).insert([
		{ id: 'local', username: 'local', usernameLower: 'local', isDeleted: true },
		{ id: 'system', username: 'system.actor', usernameLower: 'system.actor', isSuspended: true },
		{ id: 'remote', username: 'remote', usernameLower: 'remote', host: 'remote.test' },
	]);
	await resources.dataSource.getRepository(MiNote).insert([
		{ id: 'public', userId: 'local', userHost: null, visibility: 'public' },
		{ id: 'private', userId: 'local', userHost: null, visibility: 'specified' },
		{ id: 'remote-note', userId: 'remote', userHost: 'remote.test', visibility: 'home' },
	]);
	app = createBackendHttpApp(resources, database.config);
	await new Promise<void>((resolve, reject) => {
		server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, address => {
			url = `http://127.0.0.1:${address.port}`;
			resolve();
		});
		server.once('error', reject);
	});
	stop = await startQueueWorkers(resources, database.config, error => {
		throw error;
	});
});

beforeEach(async () => {
	vi.mocked(Date.now).mockReturnValue(now);
	await prepare();
});

afterAll(async () => {
	vi.restoreAllMocks();
	try {
		await stop?.();
		if (server) {
			if ('closeAllConnections' in server) {
				server.closeAllConnections();
			}
			await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
		}
		if (app) {
			await drainHttpAppWork(app);
		}
	} finally {
		try {
			await resources?.close();
		} finally {
			await queue?.obliterate({ force: true });
			await queue?.close();
			await database?.close();
		}
	}
});

async function snapshot(series: keyof typeof noteChartSchemas) {
	return Promise.all((['hour', 'day'] as const).map(span => resources.dataSource.getRepository(noteChartSchemas[series][span]).find({ order: { date: 'ASC' } })));
}

async function prepare() {
	for (const series of Object.keys(noteChartSchemas) as (keyof typeof noteChartSchemas)[]) {
		for (const span of ['hour', 'day'] as const) {
			const repository = resources.dataSource.getRepository(noteChartSchemas[series][span]);
			await repository.clear();
			const step = span === 'hour' ? 3600 : 86400;
			const date = Math.floor(now / 1000 / step) * step;
			await repository.insert([-step, 0].map(offset => ({ date: date + offset, ...(series.startsWith('perUser') ? { group: 'local' } : {}),
				...Object.fromEntries(Object.keys(repository.metadata.propertiesMap).filter(key => key.startsWith('___')).map(key => [key, key.endsWith('total') ? 99 : 7])),
			})));
		}
	}
}

test('normal startup registers one pinned daily scheduler; scheduled job overwrites current totals and listening HTTP sees the result', async () => {
	const history = await resources.dataSource.query('SELECT * FROM public.migrations ORDER BY id');
	const unchanged = await Promise.all(['drive', 'perUserDrive', 'perUserNotes'].map(series => snapshot(series as keyof typeof noteChartSchemas)));
	const oldNotes = await snapshot('notes');
	const scheduler = (await queue.getJobSchedulers()).find(row => row.name === 'resyncCharts')!;
	expect({ name: scheduler.name, pattern: scheduler.pattern, immediately: false, ...scheduler.template!.opts }).toEqual(observations.schedule);
	expect(scheduler.template!.data).toEqual({ schemaVersion: 1 });
	const scheduled = (await queue.getJobs(['delayed'])).find(job => job.name === 'resyncCharts')!;
	expect(await scheduled.getState()).toBe('delayed');
	await scheduled.promote();
	await vi.waitFor(async () => expect(await scheduled.getState()).toBe('completed'));
	for (const [index, span] of (['hour', 'day'] as const).entries()) {
		const notes = (await snapshot('notes'))[index];
		expect(notes[0]).toEqual(oldNotes[index][0]);
		expect(notes[1]).toMatchObject({ ___local_total: 2, ___remote_total: 1, ___local_inc: 7, ___remote_dec: 7, ___local_diffs_withFile: 7 });
		expect((await snapshot('users'))[index][1]).toMatchObject({ ___local_total: 2, ___remote_total: 1, ___local_inc: 7 });
		for (const series of ['notes', 'users']) {
			const response = await fetch(`${url}/api/charts/${series}?span=${span}&limit=2`, { signal: AbortSignal.timeout(10000) });
			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({ local: { total: [2, 99], inc: [7, 7] }, remote: { total: [1, 99], dec: [7, 7] } });
		}
	}
	expect(await Promise.all(['drive', 'perUserDrive', 'perUserNotes'].map(series => snapshot(series as keyof typeof noteChartSchemas)))).toEqual(unchanged);
	expect(await resources.dataSource.query('SELECT * FROM public.migrations ORDER BY id')).toEqual(history);
	const before = await snapshot('notes');
	const legacy = await queue.add('resyncCharts', {});
	await vi.waitFor(async () => expect(await legacy.getState()).toBe('completed'));
	expect(await snapshot('notes')).toEqual(before);
	const invalid = await queue.add('resyncCharts', { schemaVersion: 2 });
	await vi.waitFor(async () => expect(await invalid.getState()).toBe('failed'));
	expect(await snapshot('notes')).toEqual(before);
});

test('partial Notes save failure leaves committed hour, skips Users, and retry repairs current totals without changing deltas', async () => {
	const users = await snapshot('users');
	await resources.dataSource.query(`CREATE FUNCTION reject_resync_notes() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected resync failure'; END $$`);
	await resources.dataSource.query('CREATE TRIGGER reject_resync_notes BEFORE UPDATE ON __chart_day__notes FOR EACH ROW EXECUTE FUNCTION reject_resync_notes()');
	try {
		const failed = await queue.add('resyncCharts', {});
		await vi.waitFor(async () => expect(await failed.getState()).toBe('failed'));
		expect((await snapshot('notes'))[0][1]).toMatchObject({ ___local_total: 2, ___remote_total: 1 });
		expect((await snapshot('notes'))[1][1]).toMatchObject({ ___local_total: 99 });
		expect(await snapshot('users')).toEqual(users);
		await resources.dataSource.query('DROP TRIGGER reject_resync_notes ON __chart_day__notes');
		await failed.retry();
		await vi.waitFor(async () => expect(await failed.getState()).toBe('completed'));
		expect((await snapshot('notes'))[1][1]).toMatchObject({ ___local_total: 2, ___remote_total: 1, ___local_inc: 7 });
	} finally {
		await resources.dataSource.query('DROP TRIGGER IF EXISTS reject_resync_notes ON __chart_day__notes');
		await resources.dataSource.query('DROP FUNCTION reject_resync_notes()');
	}
});

test('first resync after an hour and UTC day boundary creates Notes/Users rows without touching Drive or per-user histories', async () => {
	vi.mocked(Date.now).mockReturnValue(now + 2 * 3600000);
	const untouched = await Promise.all(['drive', 'perUserDrive', 'perUserNotes'].map(series => snapshot(series as keyof typeof noteChartSchemas)));
	await resources.noteCharts.resync();
	for (const series of ['notes', 'users'] as const) {
		for (const rows of await snapshot(series)) {
			expect(rows).toHaveLength(3);
			expect(rows[2]).toMatchObject({ ___local_total: 2, ___remote_total: 1, ___local_inc: 0, ___remote_dec: 0 });
		}
	}
	expect(await Promise.all(['drive', 'perUserDrive', 'perUserNotes'].map(series => snapshot(series as keyof typeof noteChartSchemas)))).toEqual(untouched);
});
