/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { Queue } from 'bullmq';
import { MiMeta, MiRetentionAggregation } from 'backend-upstream/entities';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { createTestDatabase } from '../helpers/database.js';
import { configuration, freePort, launch } from '../helpers/process.js';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let source: ReturnType<typeof createDataSource>;
let queue: Queue;
beforeAll(async () => {
	database = await createTestDatabase(); await migrateDatabase(database.config.database);
	source = await createDataSource(database.config.database).initialize();
	queue = new Queue('system', baseQueueOptions(database.config.redisForJobQueue, 'system', 5000));
	await source.getRepository(MiMeta).insert({ id: 'x' });
});
afterAll(async () => {
	await queue?.obliterate({ force: true }); await queue?.close(); await source?.destroy(); await database?.close();
});
test('worker SIGTERM drains historical updates after job completes; restart keeps one scheduler and accepts queued legacy job', async () => {
	await source.getRepository(MiRetentionAggregation).insert({ id: 'past', createdAt: new Date(Date.now() - 86400000), updatedAt: new Date(0), dateKey: 'past', userIds: [], usersCount: 0 });
	const blocker = source.createQueryRunner(); await blocker.connect();
	await blocker.query('SELECT pg_advisory_lock(479)');
	await source.query('CREATE FUNCTION retention_block() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(479); RETURN NEW; END $$');
	await source.query('CREATE TRIGGER retention_block BEFORE UPDATE ON retention_aggregation FOR EACH ROW EXECUTE FUNCTION retention_block()');
	const file = await configuration({ ...database.config, http: { port: await freePort() }, processes: { ...database.config.processes, shutdownTimeoutMs: 10000 } });
	const child = launch('built/entrypoints/worker.js', file.path, { TZ: 'Asia/Tokyo' });
	try {
		await child.ready;
		const job = await queue.add('aggregateRetention', {});
		await vi.waitFor(async () => expect(await job.getState()).toBe('completed'));
		await vi.waitFor(async () => expect((await source.query('SELECT 1 FROM pg_locks WHERE locktype = \'advisory\' AND objid = 479 AND NOT granted')).length).toBe(1));
		let exited = false; void child.exit.then(() => {
			exited = true;
		});
		expect(await queue.getWorkers()).toHaveLength(1);
		child.child.kill('SIGTERM');
		await vi.waitFor(async () => expect(await queue.getWorkers()).toHaveLength(0), { timeout: 5000, interval: 20 });
		expect(exited).toBe(false);
		expect((await source.query('SELECT 1 FROM pg_locks WHERE locktype = \'advisory\' AND objid = 479 AND NOT granted')).length).toBe(1);
		expect((await source.getRepository(MiRetentionAggregation).findOneByOrFail({ id: 'past' })).data).toEqual({});
		await blocker.query('SELECT pg_advisory_unlock(479)');
		expect((await child.exit).code, child.output()).toBe(0);
		const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Tokyo' }).split('-').map(Number).join('-');
		expect((await source.getRepository(MiRetentionAggregation).findOneByOrFail({ id: 'past' })).data).toEqual({ [today]: 0 });
		const queued = await queue.add('aggregateRetention', {});
		const restarted = launch('built/entrypoints/worker.js', file.path, { TZ: 'Asia/Tokyo' });
		try {
			await restarted.ready;
			await vi.waitFor(async () => expect(await queued.getState()).toBe('completed'));
			expect((await queue.getJobSchedulers()).filter(row => row.name === 'aggregateRetention')).toHaveLength(1);
			restarted.child.kill('SIGTERM'); expect((await restarted.exit).code, restarted.output()).toBe(0);
		} finally {
			await restarted.close();
		}
	} finally {
		await blocker.query('SELECT pg_advisory_unlock(479)'); await blocker.release(); await child.close(); await file.close();
		await source.query('DROP TRIGGER retention_block ON retention_aggregation');
	}
});
