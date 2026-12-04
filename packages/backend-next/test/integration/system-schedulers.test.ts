/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Queue, Worker } from 'bullmq';
import { expect, test } from 'vitest';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { createLogger } from '../../src/platform/logger.js';
import { createTestDatabase } from '../helpers/database.js';

const known = ['tickCharts', 'resyncCharts', 'cleanCharts', 'aggregateRetention', 'clean', 'checkExpiredMutings', 'bakeBufferedReactions', 'checkModeratorsActivity', 'cleanRemoteNotes'];

test('concurrent normal startup removes obsolete scheduler keys while preserving known schedules, other queues, ordinary jobs and history', async () => {
	const database = await createTestDatabase();
	const options = baseQueueOptions(database.config.redisForJobQueue, 'system', 5000);
	const queue = new Queue('system', options);
	const other = new Queue('deliver', baseQueueOptions(database.config.redisForJobQueue, 'deliver', 5000));
	const opened: Awaited<ReturnType<typeof connectResources>>[] = [];
	try {
		await migrateDatabase(database.config.database);
		const worker = new Worker('system', async job => {
			if (job.name === 'failed-history') {
				throw Error('fixture');
			}
		}, { connection: options.connection!, prefix: options.prefix });
		try {
			const completed = await queue.add('completed-history', {}, { removeOnComplete: false });
			const failed = await queue.add('failed-history', {}, { removeOnFail: false });
			await expect.poll(() => completed.getState()).toBe('completed');
			await expect.poll(() => failed.getState()).toBe('failed');
		} finally {
			await worker.close();
		}
		for (const name of known) {
			await queue.upsertJobScheduler(name, { pattern: '0 0 * * *', immediately: false }, { name, data: {} });
		}
		// The pinned cleanup compares scheduler keys, even when the job name is still current.
		await queue.upsertJobScheduler('old-chart-key', { every: 3600000, immediately: false }, { name: 'cleanCharts', data: {} });
		await other.upsertJobScheduler('old-chart-key', { every: 3600000, immediately: false }, { name: 'cleanCharts', data: {} });
		const ordinary = await queue.add('cleanCharts', {}, { delay: 86400000 });
		const history = await queue.getJobs(['completed', 'failed']);
		const historyIds = history.map(job => job.id).sort();
		const start = async () => {
			const resources = await connectResources(database.config, createLogger('scheduler-test', () => {}));
			opened.push(resources);
		};
		await Promise.all([start(), start()]);
		expect((await queue.getJobSchedulers()).map(row => row.key).sort()).toEqual([...known].sort());
		expect((await other.getJobSchedulers()).map(row => row.key)).toEqual(['old-chart-key']);
		expect(await ordinary.getState()).toBe('delayed');
		expect((await queue.getJobs(['completed', 'failed'])).map(job => job.id).sort()).toEqual(historyIds);
		await Promise.all(opened.splice(0).map(resources => resources.close()));
		await start();
		expect((await queue.getJobSchedulers()).map(row => row.key).sort()).toEqual([...known].sort());
		expect(await ordinary.getState()).toBe('delayed');
	} finally {
		await Promise.all(opened.map(resources => resources.close()));
		await queue.obliterate({ force: true });
		await other.obliterate({ force: true });
		await queue.close();
		await other.close();
		await database.close();
	}
});
