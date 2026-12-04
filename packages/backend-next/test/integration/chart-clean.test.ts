/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Queue } from 'bullmq';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { startQueueWorkers } from '../../src/composition/queue-workers.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { createLogger } from '../../src/platform/logger.js';
import { createTestDatabase } from '../helpers/database.js';
import observations from '../../../../docs/superpowers/compatibility/chart-clean/source-observations.json' with { type: 'json' };

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let queue: Queue;
let stop: (() => Promise<void>) | undefined;
const now = observations.now;
const second = Math.floor(now / 1000);
const offsets = [-259201, -259200, -259199, -172800, -86401, -86400, -86399, 0];
const tables = observations.series.flatMap(series => ['hour', 'day'].map(span => ({ ...series, span, table: (span === 'hour' ? '__chart__' : '__chart_day__') + series.entityName.replace(/[A-Z]/g, char => '_' + char.toLowerCase()) })));

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	vi.spyOn(Date, 'now').mockReturnValue(now);
	resources = await connectResources(database.config, createLogger('chart-clean-test', () => {}));
	queue = new Queue('system', baseQueueOptions(database.config.redisForJobQueue, 'system', 5000));
	stop = await startQueueWorkers(resources, database.config, error => {
		throw error;
	});
});

beforeEach(async () => {
	vi.mocked(Date.now).mockReturnValue(now);
	for (const { table } of tables) {
		await resources.dataSource.query(`TRUNCATE "${table}" RESTART IDENTITY`);
		const columns: { column_name: string }[] = await resources.dataSource.query('SELECT column_name FROM information_schema.columns WHERE table_name = $1 AND table_schema = $2', [table, 'public']);
		const grouped = columns.some(row => row.column_name === 'group');
		const fields = columns.map(row => row.column_name).filter(name => name.startsWith('___') || name.startsWith('unique_temp___'));
		for (const offset of offsets) {
			for (const group of grouped ? ['alice', 'bob'] : [null]) {
				const names = ['date', ...(grouped ? ['group'] : []), ...fields];
				const values = [second + offset, ...(grouped ? [group] : []), ...fields.map(name => name.startsWith('unique_temp___') ? ['user1', 'user2'] : 7)];
				await resources.dataSource.query(`INSERT INTO "${table}" (${names.map(name => '"' + name + '"').join(',')}) VALUES (${values.map((_, index) => '$' + (index + 1)).join(',')})`, values);
			}
		}
	}
});

afterAll(async () => {
	vi.restoreAllMocks();
	try {
		await stop?.();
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

async function snapshot() {
	return Object.fromEntries(await Promise.all(tables.map(async ({ table }) => [table, await resources.dataSource.query(`SELECT * FROM "${table}" ORDER BY id`)])));
}

function cleaned(before: Awaited<ReturnType<typeof snapshot>>, at = now) {
	const current = Math.floor(at / 1000);
	const expected = structuredClone(before);
	for (const { table, metrics } of tables) {
		for (const row of expected[table]) {
			if (row.date > current - 259200 && row.date < current - 86400) {
				for (const metric of metrics) {
					row['unique_temp___' + metric.replaceAll('.', '_')] = [];
				}
			}
		}
	}
	return expected;
}

test('normal daily scheduler executes strict second boundaries on both spans of all groups, preserving counters and all 24 histories', async () => {
	const history = await resources.dataSource.query('SELECT * FROM public.migrations ORDER BY id');
	const before = await snapshot();
	const scheduler = (await queue.getJobSchedulers()).find(row => row.key === 'cleanCharts')!;
	expect({ name: scheduler.name, pattern: scheduler.pattern, immediately: false, ...scheduler.template!.opts }).toEqual(observations.schedule);
	expect(scheduler.template!.data).toEqual({ schemaVersion: 1 });
	const scheduled = (await queue.getJobs(['delayed'])).find(job => job.name === 'cleanCharts')!;
	expect(await scheduled.getState()).toBe('delayed');
	expect(scheduled.timestamp + scheduled.delay).toBeGreaterThan(now);
	await scheduled.promote();
	await vi.waitFor(async () => expect(await scheduled.getState()).toBe('completed'));
	expect(await snapshot()).toEqual(cleaned(before));
	expect(await resources.dataSource.query('SELECT * FROM public.migrations ORDER BY id')).toEqual(history);
	const legacy = await queue.add('cleanCharts', {});
	await vi.waitFor(async () => expect(await legacy.getState()).toBe('completed'));
	expect(await snapshot()).toEqual(cleaned(before));
	const invalid = await queue.add('cleanCharts', { schemaVersion: 2 });
	await vi.waitFor(async () => expect(await invalid.getState()).toBe('failed'));
	expect(await snapshot()).toEqual(cleaned(before));
});

test('partial span failure preserves committed clears, skips following series and automatic retry finishes the remaining arrays', async () => {
	const before = await snapshot();
	await resources.dataSource.query(`CREATE FUNCTION reject_chart_clean() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected cleanup failure'; END $$`);
	await resources.dataSource.query('CREATE TRIGGER reject_chart_clean BEFORE UPDATE ON __chart_day__active_users FOR EACH ROW EXECUTE FUNCTION reject_chart_clean()');
	try {
		const job = await queue.add('cleanCharts', {}, { attempts: 2, backoff: { type: 'fixed', delay: 2000 } });
		await vi.waitFor(async () => expect(await job.getState()).toBe('delayed'));
		await vi.waitFor(async () => expect((await snapshot()).__chart__active_users).toEqual(cleaned(before).__chart__active_users));
		const partial = await snapshot();
		expect(partial.__chart__federation).toEqual(cleaned(before).__chart__federation);
		expect(partial.__chart_day__federation).toEqual(cleaned(before).__chart_day__federation);
		expect(partial.__chart_day__active_users).toEqual(before.__chart_day__active_users);
		expect(partial.__chart__per_user_pv).toEqual(before.__chart__per_user_pv);
		expect(partial.__chart_day__per_user_pv).toEqual(before.__chart_day__per_user_pv);
		await resources.dataSource.query('DROP TRIGGER reject_chart_clean ON __chart_day__active_users');
		vi.mocked(Date.now).mockReturnValue(now + 3000);
		await vi.waitFor(async () => expect(await job.getState()).toBe('completed'), { timeout: 10000 });
		expect(await snapshot()).toEqual(cleaned(partial, now + 3000));
		expect((await queue.getJob(job.id!))!.attemptsMade).toBe(2);
	} finally {
		await resources.dataSource.query('DROP TRIGGER IF EXISTS reject_chart_clean ON __chart_day__active_users');
		await resources.dataSource.query('DROP FUNCTION reject_chart_clean()');
	}
});
