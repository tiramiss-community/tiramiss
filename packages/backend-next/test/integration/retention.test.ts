/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { Queue } from 'bullmq';
import { MiUser, MiRetentionAggregation, MiMeta } from 'backend-upstream/entities';
import { createTestDatabase } from '../helpers/database.js';
import { createRetentionSource, readRetentionSource, scheduleRetentionSource } from '../helpers/retention-source.js';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createRetentionStore, readRetention } from '../../src/platform/database/retention.js';
import { createRetentionAggregation } from '../../src/modules/retention/public.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { startQueueWorkers } from '../../src/composition/queue-workers.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { createLogger } from '../../src/platform/logger.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let source: ReturnType<typeof createDataSource>;
let queue: Queue;
const now = new Date(2026, 10, 25, 0, 0, 0).getTime();
const logger = createLogger('retention-test', () => {});
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	source = await createDataSource(database.config.database).initialize();
	queue = new Queue('system', baseQueueOptions(database.config.redisForJobQueue, 'system', 5000));
	await source.getRepository(MiMeta).insert({ id: 'x' });
});
afterAll(async () => {
	await queue?.obliterate({ force: true }); await queue?.close(); await source?.destroy(); await database?.close();
});

async function seed() {
	await source.query('TRUNCATE retention_aggregation, "user" CASCADE');
	await source.getRepository(MiUser).insert([-1, 0, 1, 2].map((delta, i) => ({
		id: String(now - 86400000 + delta), username: `u${i}`, usernameLower: `u${i}`, host: i === 3 ? 'remote.test' : null,
		lastActiveDate: new Date(now - 86400000 + delta),
	})));
	await source.getRepository(MiRetentionAggregation).insert([-1, 0, 1].map((delta, i) => ({
		id: `past${i}`, createdAt: new Date(now - 31 * 86400000 + delta), updatedAt: new Date(0), dateKey: `past${i}`,
		userIds: [String(now - 86400000), String(now - 86400000 + 1)], usersCount: 2, data: { old: 2 },
	})));
}

test('real PostgreSQL matches pinned processor strict boundaries, local date key, duplicate and API projection', async () => {
	const results = [];
	for (const upstream of [true, false]) {
		await seed();
		const aggregate = upstream ? createRetentionSource(source.manager, () => now, time => String(time ?? now)) : createRetentionAggregation({
			...createRetentionStore(source.manager), now: () => now, newId: time => String(time ?? now), report: error => {
				throw error; 
			},
		});
		await aggregate.process(); await aggregate.idle();
		const first = await source.getRepository(MiRetentionAggregation).find({ order: { id: 'ASC' } });
		await aggregate.process(); await aggregate.idle();
		expect(await source.getRepository(MiRetentionAggregation).find({ order: { id: 'ASC' } })).toEqual(first);
		results.push(first);
		expect(await readRetention(source.manager)).toEqual(await readRetentionSource(source.manager));
	}
	expect(results[1]).toEqual(results[0]);
	const rows = results[1];
	expect(rows.find(row => row.dateKey === '2026-11-25')).toMatchObject({ usersCount: 1, userIds: [String(now - 86400000 + 1)], data: {} });
	expect(rows.filter(row => row.id.startsWith('past')).map(row => row.data)).toEqual([{ old: 2 }, { old: 2 }, { old: 2, '2026-11-25': 1 }]);
});
test('latest 30 by ID and public GET cache / POST / credentials through ordinary HTTP composition', async () => {
	await source.query('TRUNCATE retention_aggregation');
	await source.getRepository(MiRetentionAggregation).insert(Array.from({ length: 35 }, (_, i) => ({ id: String(i).padStart(3, '0'), createdAt: new Date(i), updatedAt: new Date(i), dateKey: String(i), userIds: ['private-id'], usersCount: i, data: { day: i } })));
	const resources = await connectResources(database.config, logger);
	try {
		const app = createBackendHttpApp(resources, database.config);
		const get = await app.request('/api/retention');
		expect(get.status).toBe(200); expect(get.headers.get('cache-control')).toBe('public, max-age=3600');
		const body = await get.json();
		expect(body).toEqual(await readRetentionSource(source.manager)); expect(body).toHaveLength(30);
		expect(body[0]).toEqual({ createdAt: new Date(34).toISOString(), users: 34, data: { day: 34 } });
		const post = await app.request('/api/retention', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
		expect(await post.json()).toEqual(body); expect(post.headers.get('cache-control')).toBe('private, max-age=0, must-revalidate');
		await source.getRepository(MiUser).insert({ id: 'viewer', username: 'viewer', usernameLower: 'viewer', token: 'native-retention', isSuspended: true });
		const authenticated = await app.request('/api/retention', { headers: { Authorization: 'Bearer native-retention' } });
		expect(authenticated.status).toBe(200);
		expect(await authenticated.json()).toEqual(body);
		expect(authenticated.headers.get('cache-control')).toBe('private, max-age=0, must-revalidate');
		const invalid = await app.request('/api/retention', { headers: { Authorization: 'Bearer bad' } });
		expect(invalid.status).toBe(401); expect(invalid.headers.get('cache-control')).toBe('private, max-age=0, must-revalidate');
	} finally {
		await resources.close(); 
	}
});
test('normal scheduler matches pinned template, deduplicates, runs legacy payload and retries preinsert failure after restart', async () => {
	await source.query('TRUNCATE retention_aggregation');
	const resources = await connectResources(database.config, logger);
	let stop: (() => Promise<void>) | undefined;
	const sourceQueue = new Queue('source-system', baseQueueOptions(database.config.redisForJobQueue, 'source-system', 5000));
	try {
		await scheduleRetentionSource(sourceQueue);
		const pinned = (await sourceQueue.getJobSchedulers()).find(row => row.name === 'aggregateRetention')!;
		const current = (await queue.getJobSchedulers()).find(row => row.name === 'aggregateRetention')!;
		const { data, ...template } = current.template!;
		expect(data).toEqual({ schemaVersion: 1 });
		expect({ name: current.name, pattern: current.pattern, template }).toEqual({ name: pinned.name, pattern: pinned.pattern, template: pinned.template });
		const duplicate = await connectResources(database.config, logger); await duplicate.close();
		expect((await queue.getJobSchedulers()).filter(row => row.name === 'aggregateRetention')).toHaveLength(1);
		stop = await startQueueWorkers(resources, database.config, error => {
			throw error; 
		});
		const scheduled = (await queue.getJobs(['delayed'])).find(job => job.name === 'aggregateRetention')!;
		await scheduled.promote(); await vi.waitFor(async () => expect(await scheduled.getState()).toBe('completed'));
		expect(await source.getRepository(MiRetentionAggregation).count()).toBe(1);
		await queue.removeJobScheduler('aggregateRetention');
		await stop(); stop = undefined;
		await source.query('TRUNCATE retention_aggregation');
		await source.query('CREATE FUNCTION retention_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION \'injected\'; END $$');
		await source.query('CREATE TRIGGER retention_failure BEFORE INSERT ON retention_aggregation FOR EACH STATEMENT EXECUTE FUNCTION retention_fail()');
		const legacy = await queue.add('aggregateRetention', {});
		stop = await startQueueWorkers(resources, database.config, error => {
			throw error; 
		});
		await vi.waitFor(async () => expect(await legacy.getState()).toBe('failed'));
		await source.query('DROP TRIGGER retention_failure ON retention_aggregation');
		await legacy.retry(); await vi.waitFor(async () => expect(await legacy.getState()).toBe('completed'));
		expect(await source.getRepository(MiRetentionAggregation).count()).toBe(1);
		const versioned = await queue.add('aggregateRetention', { schemaVersion: 1 });
		await vi.waitFor(async () => expect(await versioned.getState()).toBe('completed'));
		expect(await source.getRepository(MiRetentionAggregation).count()).toBe(1);
		const invalid = await queue.add('aggregateRetention', { schemaVersion: 2 });
		await vi.waitFor(async () => expect(await invalid.getState()).toBe('failed'));
		expect((await queue.getJob(invalid.id!))?.failedReason).toBe('INVALID_JOB_PAYLOAD');
	} finally {
		await stop?.(); await resources.close(); await sourceQueue.obliterate({ force: true }); await sourceQueue.close();
		await source.query('DROP TRIGGER IF EXISTS retention_failure ON retention_aggregation');
	}
});

test('concurrent aggregation workers commit a single cohort for the local day', async () => {
	await source.query('TRUNCATE retention_aggregation');
	let counter = 0;
	const create = () => createRetentionAggregation({ ...createRetentionStore(source.manager), now: () => now, newId: time => String(time ?? now + counter++), report: error => {
 throw error; 
} });
	const left = create(), right = create();
	await Promise.all([left.process(), right.process()]);
	await Promise.all([left.idle(), right.idle()]);
	expect(await source.getRepository(MiRetentionAggregation).count()).toBe(1);
});
