/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Queue } from 'bullmq';
import { MiNote, MiUser } from 'backend-upstream/entities';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { noteChartSchemas } from '../../src/platform/database/chart/schema.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { createTestDatabase } from '../helpers/database.js';
import { configuration, freePort, launch } from '../helpers/process.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let source: ReturnType<typeof createDataSource>;
let queue: Queue;
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	source = await createDataSource(database.config.database).initialize();
	queue = new Queue('system', baseQueueOptions(database.config.redisForJobQueue, 'system', 5000));
	await source.getRepository(MiUser).insert({ id: 'local', username: 'local', usernameLower: 'local' });
	await source.getRepository(MiNote).insert({ id: 'note', userId: 'local', userHost: null, visibility: 'specified' });
});

afterAll(async () => {
	await queue?.obliterate({ force: true });
	await queue?.close();
	await source?.destroy();
	await database?.close();
});

test('normal worker SIGTERM waits for accepted resync; restart accepts queued legacy job and preserves one scheduler', async () => {
	const blocker = source.createQueryRunner();
	await blocker.connect();
	await blocker.query('SELECT pg_advisory_lock(477)');
	await source.query(`CREATE FUNCTION resync_block() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(477); RETURN NEW; END $$`);
	await source.query('CREATE TRIGGER resync_block BEFORE UPDATE ON __chart__notes FOR EACH ROW EXECUTE FUNCTION resync_block()');
	const file = await configuration({ ...database.config, http: { port: await freePort() }, processes: { ...database.config.processes, shutdownTimeoutMs: 10000 } });
	let child = launch('built/entrypoints/worker.js', file.path);
	try {
		await child.ready;
		const job = await queue.add('resyncCharts', {});
		await vi.waitFor(async () => expect((await source.query("SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = 477 AND NOT granted")).length).toBe(1));
		let exited = false;
		void child.exit.then(() => {
			exited = true;
		});
		child.child.kill('SIGTERM');
		await new Promise(resolve => setTimeout(resolve, 100));
		expect(exited).toBe(false);
		expect(await job.getState()).toBe('active');
		expect(await source.getRepository(noteChartSchemas.users.hour).count()).toBe(0);
		await blocker.query('SELECT pg_advisory_unlock(477)');
		expect((await child.exit).code, child.output()).toBe(0);
		expect(await job.getState()).toBe('completed');
		expect(await source.getRepository(noteChartSchemas.notes.hour).find()).toMatchObject([{ ___local_total: 1 }]);
		expect(await source.getRepository(noteChartSchemas.users.hour).find()).toMatchObject([{ ___local_total: 1 }]);
		const queued = await queue.add('resyncCharts', {});
		child = launch('built/entrypoints/worker.js', file.path);
		await child.ready;
		await vi.waitFor(async () => expect(await queued.getState()).toBe('completed'));
		expect((await queue.getJobSchedulers()).filter(row => row.name === 'resyncCharts')).toHaveLength(1);
		child.child.kill('SIGTERM');
		expect((await child.exit).code, child.output()).toBe(0);
	} finally {
		await blocker.query('SELECT pg_advisory_unlock(477)');
		await blocker.release();
		await child.close();
		await file.close();
		await source.query('DROP TRIGGER resync_block ON __chart__notes');
		await source.query('DROP FUNCTION resync_block()');
	}
});

test('normal HTTP process registers the daily scheduler without consuming waiting resync jobs', async () => {
	await queue.removeJobScheduler('resyncCharts');
	const file = await configuration({ ...database.config, http: { port: await freePort() } });
	const child = launch('built/entrypoints/http.js', file.path);
	try {
		await child.ready;
		expect((await queue.getJobSchedulers()).filter(row => row.name === 'resyncCharts')).toHaveLength(1);
		const job = await queue.add('resyncCharts', {});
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
