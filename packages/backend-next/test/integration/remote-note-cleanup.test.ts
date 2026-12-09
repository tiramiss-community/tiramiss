/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { Redis } from 'ioredis';
import { Queue } from 'bullmq';
import { MiMeta, MiUser, MiNote, MiNoteFavorite, MiNoteReaction, MiUserNotePining } from 'backend-upstream/entities';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createRemoteNoteCleanupStore } from '../../src/platform/database/remote-note-cleanup.js';
import { createCleanRemoteNotes } from '../../src/modules/maintenance/public.js';
import { createTestDatabase } from '../helpers/database.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { startQueueWorkers } from '../../src/composition/queue-workers.js';
import { createLogger } from '../../src/platform/logger.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import corpus from '../../../../docs/superpowers/compatibility/remote-note-cleanup/corpus.json' with { type: 'json' };
import observations from '../../../../docs/superpowers/compatibility/remote-note-cleanup/observations.json' with { type: 'json' };

interface FixtureNote { id: string; local?: boolean; replyId?: string; renoteId?: string; pin?: boolean; favorite?: boolean; localReaction?: boolean; remoteReaction?: boolean; clip?: boolean; page?: boolean }
interface FixtureCase { id: string; notes: FixtureNote[]; enabled?: boolean; maxDuration?: number; cursor?: string; stopAfterBatch?: boolean; disableAfterBatch?: boolean; timeouts?: number; race?: string }
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let source: ReturnType<typeof createDataSource>;
let redis: Redis;
let queue: Queue;
const key = 'cleanRemoteNotes:cursor';
const logger = createLogger('cleanup-test', () => {});
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	source = await createDataSource({ ...database.config.database, extra: { statement_timeout: 50 } }, 30000, logger).initialize();
	redis = new Redis(database.config.redis);
	queue = new Queue('system', baseQueueOptions(database.config.redisForJobQueue, 'system', 5000));
	await source.getRepository(MiUser).insert([{ id: 'local', username: 'local', usernameLower: 'local' }, { id: 'remote', username: 'remote', usernameLower: 'remote', host: 'remote.test' }]);
});
afterAll(async () => {
	await queue?.obliterate({ force: true }); await queue?.close(); await redis?.quit(); await source?.destroy(); await database?.close();
});

async function prepare(item: FixtureCase) {
	await source.query('DROP TABLE IF EXISTS cleanup_restrict');
	await source.query('DROP TRIGGER IF EXISTS cleanup_failure ON note');
	await source.query('TRUNCATE note CASCADE');
	await redis.del(key);
	if (item.cursor) {
		await redis.set(key, item.cursor);
	}
	for (const row of item.notes) {
		await source.getRepository(MiNote).insert({ visibility: 'public', id: row.id, userId: row.local ? 'local' : 'remote', userHost: row.local ? null : 'remote.test', replyId: row.replyId ?? null, renoteId: row.renoteId ?? null, clippedCount: row.clip ? 1 : 0, pageCount: row.page ? 1 : 0 });
		if (row.pin) {
			await source.getRepository(MiUserNotePining).insert({ id: row.id, userId: 'local', noteId: row.id });
		}
		if (row.favorite) {
			await source.getRepository(MiNoteFavorite).insert({ id: row.id, userId: 'local', noteId: row.id });
		}
		if (row.localReaction || row.remoteReaction) {
			await source.getRepository(MiNoteReaction).insert({ id: row.id, userId: row.localReaction ? 'local' : 'remote', noteId: row.id, reaction: 'a' });
		}
	}
}

for (const item of corpus.cases as FixtureCase[]) {
	test(`real PG/Redis matches pinned cleanup: ${item.id}`, async () => {
		await prepare(item);
		let now = 2000000000000;
		let enabled = item.enabled ?? true;
		let timeouts = item.timeouts ?? 0;
		const limits: number[] = [];
		const writes: (string | null)[] = [];
		const adapterSource = Object.create(source) as typeof source;
		adapterSource.createQueryBuilder = () => {
			const query = source.createQueryBuilder();
			const original = query.getRawMany.bind(query);
			query.getRawMany = async () => {
				limits.push(Number(/LIMIT (\d+)/.exec(query.getQuery())?.[1]));
				if (timeouts-- > 0) {
					query.addSelect('(SELECT pg_sleep(0.2))', 'injected_delay');
				}
				return original();
			};
			return query;
		};
		const store = createRemoteNoteCleanupStore(adapterSource);
		let injected = false;
		const clean = createCleanRemoteNotes({
			...store,
			async deleteNotes(ids) {
				if (!injected && item.race) {
					injected = true;
					if (item.race === 'favorite') {
						await source.getRepository(MiNoteFavorite).insert({ id: 'race', userId: 'local', noteId: ids[0] });
					}
					if (item.race === 'reply') {
						await source.getRepository(MiNote).insert({ visibility: 'public', id: '800', userId: 'local', replyId: ids[0] });
					}
					if (item.race === 'restrict') {
						await source.query('CREATE TABLE cleanup_restrict (id text REFERENCES note(id) ON DELETE RESTRICT)');
						await source.query('INSERT INTO cleanup_restrict VALUES ($1)', [ids[0]]);
					}
					if (item.race === 'database') {
						await source.query('CREATE OR REPLACE FUNCTION cleanup_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION \'injected\'; END $$');
						await source.query('CREATE TRIGGER cleanup_failure BEFORE DELETE ON note FOR EACH STATEMENT EXECUTE FUNCTION cleanup_fail()');
					}
				}
				await store.deleteNotes(ids);
				if (item.stopAfterBatch) {
					now += 3600000;
				}
				if (item.disableAfterBatch) {
					enabled = false;
				}
			},
			readSettings: async () => ({ enabled, maxDurationMs: (item.maxDuration ?? 60) * 60000, expiryDays: 90 }),
			readCursor: () => redis.get(key),
			async writeCursor(value) {
				writes.push(value);
				if (value === null) {
					await redis.del(key);
				} else {
					await redis.set(key, value);
				}
			},
			now: () => now, monotonicNow: () => 0, newId: () => corpus.newestLimit, createdAtFromId: Number, sleep: async () => {},
		});
		let outcome;
		try {
			outcome = await clean();
		} catch (error) {
			outcome = { errorCode: store.errorCode(error) };
		}
		const actual = { id: item.id, outcome, writes, limits, cursor: await redis.get(key), rows: await source.getRepository(MiNote).find({ select: { id: true, replyId: true, renoteId: true }, order: { id: 'ASC' } }), favorites: await source.getRepository(MiNoteFavorite).count() };
		expect(actual).toEqual(observations.cases.find(row => row.id === item.id));
	});
}

test('normal startup preserves current scheduler keys owned by other handlers and removes obsolete keys', async () => {
	await prepare({ id: 'scheduler-ownership', notes: [] });
	await queue.upsertJobScheduler('tickCharts', { pattern: '55 * * * *' }, { name: 'tickCharts', data: {} });
	const otherCurrent = (await queue.getJobSchedulers()).find(row => row.key === 'tickCharts');
	await queue.upsertJobScheduler('other-owner', { pattern: '0 5 * * *' }, { name: 'cleanRemoteNotes' });
	const resources = await connectResources(database.config, logger);
	try {
		const schedulers = await queue.getJobSchedulers();
		expect(schedulers.find(row => row.key === 'tickCharts')).toEqual(otherCurrent);
		expect(schedulers.find(row => row.key === 'other-owner')).toBeUndefined();
	} finally {
		await resources.close();
		await queue.removeJobScheduler('tickCharts');
	}
});

test('normal scheduler emits version1; worker accepts it and pinned empty payloads, rejecting unknown formats before cleanup', async () => {
	await prepare({ id: 'worker', notes: [] });
	await source.getRepository(MiMeta).insert({ id: 'x', enableRemoteNotesCleaning: true });
	const resources = await connectResources(database.config, logger);
	let stop: (() => Promise<void>) | undefined;
	try {
		const scheduler = (await queue.getJobSchedulers()).find(row => row.name === 'cleanRemoteNotes')!;
		const { data, ...pinnedTemplate } = scheduler.template!;
		expect(data).toEqual({ schemaVersion: 1 });
		// Version metadata is a deliberate producer difference; pinned observations remain unchanged.
		expect({ name: scheduler.name, pattern: scheduler.pattern, template: pinnedTemplate }).toEqual(observations.schedule);
		expect((await queue.getJobSchedulers()).map(row => row.name).sort()).toEqual(['aggregateRetention', 'checkExpiredMutings', 'clean', 'cleanCharts', 'cleanRemoteNotes', 'resyncCharts']);
		const scheduled = (await queue.getJobs(['delayed'])).find(job => job.name === 'cleanRemoteNotes')!;
		expect(scheduled.data).toEqual({ schemaVersion: 1 });
		stop = await startQueueWorkers(resources, database.config, error => {
			throw error;
		});
		await scheduled.promote();
		await vi.waitFor(async () => expect(await scheduled.getState()).toBe('completed'));
		expect((await queue.getJob(scheduled.id!))?.returnvalue).toMatchObject({ skipped: false, cursor: null, deletedCount: 0 });
		await queue.removeJobScheduler('cleanRemoteNotes');
		const legacy = await queue.add('cleanRemoteNotes', {});
		await vi.waitFor(async () => expect(await legacy.getState()).toBe('completed'));
		expect((await queue.getJob(legacy.id!))?.returnvalue).toMatchObject({ skipped: false, cursor: null, deletedCount: 0 });
		await source.getRepository(MiNote).insert({ visibility: 'public', id: '100', userId: 'remote', userHost: 'remote.test' });
		await redis.set(key, '0');
		const readCursor = vi.spyOn(resources.redis, 'get');
		const invalid = await Promise.all([{ schemaVersion: 2 }, { schemaVersion: '1' }, { schemaVersion: 1, extra: true }].map(payload => queue.add('cleanRemoteNotes', payload)));
		await vi.waitFor(async () => {
			for (const job of invalid) {
				expect(await job.getState()).toBe('failed');
				expect((await queue.getJob(job.id!))?.failedReason).toBe('INVALID_JOB_PAYLOAD');
			}
		});
		expect(readCursor).not.toHaveBeenCalled();
		readCursor.mockRestore();
		expect(await redis.get(key)).toBe('0');
		expect(await source.getRepository(MiNote).count()).toBe(1);
	} finally {
		await stop?.(); await resources.close();
	}
});

test('normal worker retains failed batch cursor and accepts an explicit retry after the database recovers', async () => {
	// The preceding scheduler test promotes a future iteration; remove its retained identity.
	await queue.obliterate({ force: true });
	await prepare({ id: 'worker-retry', notes: [{ id: '100' }] });
	await redis.set(key, '0');
	const resources = await connectResources(database.config, logger);
	let stop: (() => Promise<void>) | undefined;
	try {
		await source.query("CREATE OR REPLACE FUNCTION cleanup_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected'; END $$");
		await source.query('CREATE TRIGGER cleanup_failure BEFORE DELETE ON note FOR EACH STATEMENT EXECUTE FUNCTION cleanup_fail()');
		stop = await startQueueWorkers(resources, database.config, error => {
			throw error;
		});
		const job = await queue.add('cleanRemoteNotes', {});
		await vi.waitFor(async () => expect(await job.getState()).toBe('failed'));
		expect(await redis.get(key)).toBe('0');
		expect(await source.getRepository(MiNote).count()).toBe(1);
		await source.query('DROP TRIGGER cleanup_failure ON note');
		await job.retry();
		await vi.waitFor(async () => expect(await job.getState()).toBe('completed'));
		expect(await redis.get(key)).toBeNull();
		expect(await source.getRepository(MiNote).count()).toBe(0);
		expect((await queue.getJob(job.id!))?.attemptsMade).toBe(2);
	} finally {
		await stop?.(); await resources.close();
		await source.query('DROP TRIGGER IF EXISTS cleanup_failure ON note');
	}
});
