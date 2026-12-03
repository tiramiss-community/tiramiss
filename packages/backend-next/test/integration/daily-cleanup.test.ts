/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { Queue } from 'bullmq';
import { MiUser, MiUserIp, MiAntenna, MiRole, MiRoleAssignment, MiReversiGame, MiMeta } from 'backend-upstream/entities';
import { createTestDatabase } from '../helpers/database.js';
import { createDailyCleanupSource, scheduleDailyCleanupSource } from '../helpers/daily-cleanup-source.js';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createDailyCleanupStore } from '../../src/platform/database/daily-cleanup.js';
import { createDailyCleanup } from '../../src/modules/maintenance/public.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { startQueueWorkers } from '../../src/composition/queue-workers.js';
import { createLogger } from '../../src/platform/logger.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let source: ReturnType<typeof createDataSource>;
let queue: Queue;
const now = 2000000000000;
const logger = createLogger('daily-cleanup-test', () => { });
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	source = await createDataSource(database.config.database).initialize();
	queue = new Queue('system', baseQueueOptions(database.config.redisForJobQueue, 'system', 5000));
	await source.getRepository(MiUser).insert([{ id: 'u1', username: 'u1', usernameLower: 'u1' }, { id: 'u2', username: 'u2', usernameLower: 'u2' }]);
	await source.getRepository(MiMeta).insert({ id: 'x' });
});
afterAll(async () => {
	await queue?.obliterate({ force: true });
	await queue?.close();
	await source?.destroy();
	await database?.close();
});

async function seed() {
	await source.query('TRUNCATE user_ip, antenna, role_assignment, role, reversi_game CASCADE');
	await source.getRepository(MiUserIp).insert([-1, 0, 1].map((delta, i) => ({ createdAt: new Date(now - 90 * 86400000 + delta), userId: 'u1', ip: `192.0.2.${i}` })));
	await source.getRepository(MiAntenna).insert([-1, 0, 1].map((delta, i) => ({ id: `a${i}`, name: `a${i}`, userId: 'u1', src: 'all' as const, withFile: false, lastUsedAt: new Date(now - 100 + delta), isActive: true })));
	for (const [i, delta] of [-1, 0, 1, null].entries()) {
		await source.getRepository(MiRole).insert({ id: `r${i}`, name: `r${i}`, description: '', updatedAt: new Date(now), lastUsedAt: new Date(now) });
		await source.getRepository(MiRoleAssignment).insert({ id: `as${i}`, roleId: `r${i}`, userId: 'u1', expiresAt: delta === null ? null : new Date(now + delta) });
	}
	// Deterministic order-preserving IDs preserve a true threshold-equality case.
	for (const [i, delta] of [-1, 0, 1, -2].entries()) {
		await source.getRepository(MiReversiGame).insert({ id: String(now - 600000 + delta), user1Id: 'u1', user2Id: 'u2', map: [], bw: 'random', isStarted: i === 3 });
	}
}

async function snapshot() {
	return {
		ips: (await source.getRepository(MiUserIp).find({ order: { ip: 'ASC' } })).map(row => row.ip),
		antennas: (await source.getRepository(MiAntenna).find({ order: { id: 'ASC' } })).map(row => [row.id, row.isActive]),
		roles: (await source.getRepository(MiRoleAssignment).find({ order: { id: 'ASC' } })).map(row => row.id),
		games: (await source.getRepository(MiReversiGame).find({ order: { id: 'ASC' } })).map(row => [row.id, row.isStarted]),
	};
}

test.each([100, 0, -1])('all four real PG sets match literal upstream with threshold %i and rerun', async (threshold) => {
	const results = [];
	for (const upstream of [true, false]) {
		await seed();
		const dependencies = { ...createDailyCleanupStore(source.manager, String), now: () => now, deactivateAntennaThreshold: threshold, report: (error: unknown) => {
				throw error;
			} };
		const cleanup = upstream ? createDailyCleanupSource(dependencies, { manager: source.manager, newId: String }) : createDailyCleanup(dependencies);
		await cleanup.process();
		await cleanup.idle();
		const first = await snapshot();
		await cleanup.process();
		await cleanup.idle();
		expect(await snapshot()).toEqual(first);
		results.push(first);
	}
	expect(results[1]).toEqual(results[0]);
	expect(results[1]).toEqual({ ips: ['192.0.2.1', '192.0.2.2'], antennas: [['a0', threshold <= 0], ['a1', true], ['a2', true]], roles: ['as1', 'as2', 'as3'], games: [[String(now - 600002), true], [String(now - 600000), false], [String(now - 599999), false]] });
});
test('normal Redis scheduler, legacy/versioned payloads, role failure and explicit retry', async () => {
	await seed();
	const resources = await connectResources({ ...database.config, deactivateAntennaThreshold: 0 }, logger);
	let stop: (() => Promise<void>) | undefined;
	try {
		const sourceQueue = new Queue('source-system', baseQueueOptions(database.config.redisForJobQueue, 'source-system', 5000));
  try {
   await scheduleDailyCleanupSource(sourceQueue);
   const pinned = (await sourceQueue.getJobSchedulers()).find(row => row.name === 'clean')!;
   const current = (await queue.getJobSchedulers()).find(row => row.name === 'clean')!;
   const { data, ...template } = current.template!;
   expect(data).toEqual({ schemaVersion: 1 });
   expect({ name: current.name, pattern: current.pattern, template }).toEqual({ name: pinned.name, pattern: pinned.pattern, template: pinned.template });
  } finally {
 await sourceQueue.obliterate({ force: true }); await sourceQueue.close(); 
}
  const schedule = (await queue.getJobSchedulers()).find(row => row.name === 'clean')!;
		expect(schedule).toMatchObject({ name: 'clean', pattern: '0 0 * * *', template: { data: { schemaVersion: 1 }, opts: { removeOnComplete: { age: 604800 }, removeOnFail: { age: 604800 } } } });
		stop = await startQueueWorkers(resources, database.config, error => {
			throw error;
		});
		const scheduled = (await queue.getJobs(['delayed'])).find(job => job.name === 'clean')!;
		await scheduled.promote();
		await vi.waitFor(async () => expect(await scheduled.getState()).toBe('completed'));
		await queue.removeJobScheduler('clean');
		await source.query("CREATE OR REPLACE FUNCTION daily_cleanup_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected'; END $$");
		await source.query('CREATE TRIGGER daily_cleanup_failure BEFORE DELETE ON role_assignment FOR EACH STATEMENT EXECUTE FUNCTION daily_cleanup_fail()');
		// Old real-time role forces the awaited DELETE regardless of the finite-comparison clock.
		await source.getRepository(MiRoleAssignment).update('as0', { expiresAt: new Date(0) });
		const legacy = await queue.add('clean', {});
		await vi.waitFor(async () => expect(await legacy.getState()).toBe('failed'));
		await source.query('DROP TRIGGER daily_cleanup_failure ON role_assignment');
		await legacy.retry();
		await vi.waitFor(async () => expect(await legacy.getState()).toBe('completed'));
		expect(await source.getRepository(MiRoleAssignment).findOneBy({ id: 'as0' })).toBeNull();
		const versioned = await queue.add('clean', { schemaVersion: 1 });
		await vi.waitFor(async () => expect(await versioned.getState()).toBe('completed'));
		const invalid = await queue.add('clean', { schemaVersion: 2 });
		await vi.waitFor(async () => expect(await invalid.getState()).toBe('failed'));
		expect((await queue.getJob(invalid.id!))?.failedReason).toBe('INVALID_JOB_PAYLOAD');
	} finally {
		await stop?.();
		await resources.close();
		await source.query('DROP TRIGGER IF EXISTS daily_cleanup_failure ON role_assignment');
	}
});
