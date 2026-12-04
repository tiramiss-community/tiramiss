/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Queue } from 'bullmq';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { createTestDatabase } from '../helpers/database.js';
import { configuration, freePort, launch } from '../helpers/process.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let source: ReturnType<typeof createDataSource>;
let queue: Queue;
let otherScheduler: unknown;
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	source = await createDataSource(database.config.database).initialize();
	queue = new Queue('system', baseQueueOptions(database.config.redisForJobQueue, 'system', 5000));
	const date = Math.floor(Date.now() / 1000) - 172800;
	await source.query('INSERT INTO __chart__federation (date, "unique_temp___deliveredInstances") VALUES ($1, $2)', [date, ['host.test']]);
	await source.query('INSERT INTO __chart_day__federation (date, "unique_temp___deliveredInstances") VALUES ($1, $2)', [date, ['host.test']]);
	await queue.upsertJobScheduler('cleanCharts', { pattern: '0 7 * * *' }, { name: 'cleanCharts', data: {} });
	await queue.upsertJobScheduler('tickCharts', { pattern: '55 * * * *' }, { name: 'tickCharts', data: {} });
	await queue.upsertJobScheduler('other-owner', { pattern: '0 8 * * *' }, { name: 'cleanCharts', data: {} });
	otherScheduler = (await queue.getJobSchedulers()).find(row => row.key === 'tickCharts');
});

afterAll(async () => {
	await queue?.obliterate({ force: true });
	await queue?.close();
	await source?.destroy();
	await database?.close();
});

test('normal worker SIGTERM waits for accepted clean; restart accepts queued legacy job and preserves one scheduler', async () => {
	const blocker = source.createQueryRunner();
	await blocker.connect();
	await blocker.query('SELECT pg_advisory_lock(478)');
	await source.query(`CREATE FUNCTION clean_block() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(478); RETURN NEW; END $$`);
	await source.query('CREATE TRIGGER clean_block BEFORE UPDATE ON __chart__federation FOR EACH ROW EXECUTE FUNCTION clean_block()');
	const file = await configuration({ ...database.config, http: { port: await freePort() }, processes: { ...database.config.processes, shutdownTimeoutMs: 10000 } });
	let child = launch('built/entrypoints/worker.js', file.path);
	try {
		await child.ready;
		const job = await queue.add('cleanCharts', {});
		await vi.waitFor(async () => expect((await source.query("SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = 478 AND NOT granted")).length).toBe(1));
		let exited = false;
		void child.exit.then(() => {
			exited = true;
		});
		child.child.kill('SIGTERM');
		await new Promise(resolve => setTimeout(resolve, 100));
		expect(exited).toBe(false);
		expect(await job.getState()).toBe('active');
		expect((await source.query('SELECT "unique_temp___deliveredInstances" FROM __chart__federation'))[0].unique_temp___deliveredInstances).toEqual(['host.test']);
		await blocker.query('SELECT pg_advisory_unlock(478)');
		expect((await child.exit).code, child.output()).toBe(0);
		expect(await job.getState()).toBe('completed');
		expect((await source.query('SELECT "unique_temp___deliveredInstances" FROM __chart__federation'))[0].unique_temp___deliveredInstances).toEqual([]);
		expect((await source.query('SELECT "unique_temp___deliveredInstances" FROM __chart_day__federation'))[0].unique_temp___deliveredInstances).toEqual([]);
		const queued = await queue.add('cleanCharts', {});
		child = launch('built/entrypoints/worker.js', file.path);
		await child.ready;
		await vi.waitFor(async () => expect(await queued.getState()).toBe('completed'));
		const schedulers = await queue.getJobSchedulers();
		expect(schedulers.filter(row => row.name === 'cleanCharts')).toHaveLength(1);
		expect(schedulers.find(row => row.key === 'cleanCharts')).toMatchObject({ pattern: '0 0 * * *', template: { data: { schemaVersion: 1 } } });
		expect(schedulers.find(row => row.key === 'tickCharts')).toEqual(otherScheduler);
		expect(schedulers.find(row => row.key === 'other-owner')).toBeUndefined();
		child.child.kill('SIGTERM');
		expect((await child.exit).code, child.output()).toBe(0);
	} finally {
		await blocker.query('SELECT pg_advisory_unlock(478)');
		await blocker.release();
		await child.close();
		await file.close();
		await source.query('DROP TRIGGER clean_block ON __chart__federation');
		await source.query('DROP FUNCTION clean_block()');
	}
});

test('normal HTTP process registers the daily scheduler without consuming waiting clean jobs', async () => {
	await queue.removeJobScheduler('cleanCharts');
	const file = await configuration({ ...database.config, http: { port: await freePort() } });
	const child = launch('built/entrypoints/http.js', file.path);
	try {
		await child.ready;
		expect((await queue.getJobSchedulers()).filter(row => row.name === 'cleanCharts')).toHaveLength(1);
		const job = await queue.add('cleanCharts', {});
		expect(await job.getState()).toBe('waiting');
		expect(await queue.getWorkers()).toHaveLength(0);
		await job.remove();
		child.child.kill('SIGTERM');
		expect((await child.exit).code, child.output()).toBe(0);
	} finally {
		await child.close();
		await file.close();
	}
});

test('SIGTERM also waits for a blocked sibling after the other span has already failed its job', async () => {
	await source.query(`UPDATE __chart__federation SET "unique_temp___deliveredInstances" = ARRAY['hour-kept']`);
	await source.query(`UPDATE __chart_day__federation SET "unique_temp___deliveredInstances" = ARRAY['day-pending']`);
	const blocker = source.createQueryRunner();
	await blocker.connect();
	await blocker.query('SELECT pg_advisory_lock(479)');
	await source.query(`CREATE FUNCTION clean_hour_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'hour failed'; END $$`);
	await source.query(`CREATE FUNCTION clean_day_block() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(479); RETURN NEW; END $$`);
	await source.query('CREATE TRIGGER clean_hour_failure BEFORE UPDATE ON __chart__federation FOR EACH ROW EXECUTE FUNCTION clean_hour_failure()');
	await source.query('CREATE TRIGGER clean_day_block BEFORE UPDATE ON __chart_day__federation FOR EACH ROW EXECUTE FUNCTION clean_day_block()');
	const file = await configuration({ ...database.config, http: { port: await freePort() }, processes: { ...database.config.processes, shutdownTimeoutMs: 10000 } });
	const child = launch('built/entrypoints/worker.js', file.path);
	try {
		await child.ready;
		const job = await queue.add('cleanCharts', {});
		await vi.waitFor(async () => expect(await job.getState()).toBe('failed'));
		await vi.waitFor(async () => expect((await source.query("SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = 479 AND NOT granted")).length).toBe(1));
		let exited = false;
		void child.exit.then(() => {
			exited = true;
		});
		child.child.kill('SIGTERM');
		await new Promise(resolve => setTimeout(resolve, 100));
		expect(exited).toBe(false);
		await blocker.query('SELECT pg_advisory_unlock(479)');
		expect((await child.exit).code, child.output()).toBe(0);
		expect((await source.query('SELECT "unique_temp___deliveredInstances" FROM __chart__federation'))[0].unique_temp___deliveredInstances).toEqual(['hour-kept']);
		expect((await source.query('SELECT "unique_temp___deliveredInstances" FROM __chart_day__federation'))[0].unique_temp___deliveredInstances).toEqual([]);
	} finally {
		await blocker.query('SELECT pg_advisory_unlock(479)');
		await blocker.release();
		await child.close();
		await file.close();
		await source.query('DROP TRIGGER clean_hour_failure ON __chart__federation');
		await source.query('DROP TRIGGER clean_day_block ON __chart_day__federation');
		await source.query('DROP FUNCTION clean_hour_failure()');
		await source.query('DROP FUNCTION clean_day_block()');
	}
});
