/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { Redis } from 'ioredis';
import { openUserMuting } from '../../src/composition/user-mute.js';
import { createChannelMuteRuntime } from '../../src/composition/channel-mute.js';
import { createChannelMuteStore } from '../../src/platform/database/channel-mute.js';
import { createChannelMuteCache } from '../../src/platform/channel-mute-cache.js';
import { Queue } from 'bullmq';
import { MiUser, MiMuting, MiRenoteMuting, MiChannel, MiChannelMuting } from 'backend-upstream/entities';
import { createTestDatabase } from '../helpers/database.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createLogger } from '../../src/platform/logger.js';
import { createExpiredMutingsHandler } from '../../src/composition/expired-mutings-job.js';
import { startQueueWorkers } from '../../src/composition/queue-workers.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { expiredMutingsSource, scheduleExpiredMutingsSource } from '../helpers/expired-mutings-source.js';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let queue: Queue;
const now = 2000000000000;
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('expiry-test', () => {}));
	queue = new Queue('system', baseQueueOptions(database.config.redisForJobQueue, 'system', 5000));
	const manager = resources.dataSource.manager;
	await manager.getRepository(MiUser).insert(['alice', 'bob', 'carol', 'dan', 'eve'].map(id => ({ id, username: id, usernameLower: id })));
	await manager.getRepository(MiChannel).insert(['past', 'equal', 'future', 'null'].map(id => ({ id, userId: 'alice', name: id })));
});
afterAll(async () => {
	await queue?.obliterate({ force: true }); await queue?.close(); await resources?.close(); await database?.close();
});
beforeEach(async () => {
	await resources.userMuting.idle(); await resources.channelMuting.idle();
	await resources.dataSource.query('TRUNCATE muting, renote_muting, channel_muting');
	await resources.userMuting.muted.delete('alice');
	await resources.channelMuting.cache.delete('alice');
});

async function seed(at: number) {
	const manager = resources.dataSource.manager;
	await manager.getRepository(MiMuting).insert(['bob', 'carol', 'dan', 'eve'].map((muteeId, i) => ({ id: `m${i}`, muterId: 'alice', muteeId, expiresAt: i === 3 ? null : new Date(at + i - 1) })));
	await manager.getRepository(MiRenoteMuting).insert({ id: 'renote', muterId: 'alice', muteeId: 'bob' });
	await manager.getRepository(MiChannelMuting).insert(['past', 'equal', 'future', 'null'].map((channelId, i) => ({ id: `c${i}`, userId: 'alice', channelId, expiresAt: i === 3 ? null : new Date(at + i - 1) })));
}

async function remaining() {
	return {
		users: (await resources.dataSource.getRepository(MiMuting).find({ order: { id: 'ASC' } })).map(row => row.id),
		channels: (await resources.dataSource.getRepository(MiChannelMuting).find({ order: { id: 'ASC' } })).map(row => row.id),
		renotes: await resources.dataSource.getRepository(MiRenoteMuting).count(),
	};
}

test('literal pinned processor and both services match strict past deletion, equal/null/future retention and cache refresh', async () => {
	await seed(now);
	const calls = { user: [] as string[], channel: [] as string[] };
	await expiredMutingsSource(resources.dataSource.manager, now, async id => {
 calls.user.push(id); 
}, async id => {
 calls.channel.push(id); 
})();
	const source = await remaining();
	expect(calls).toEqual({ user: ['alice'], channel: ['alice'] });
	await resources.dataSource.query('TRUNCATE muting, renote_muting, channel_muting');
	await seed(now);
	await resources.userMuting.muted.fetch('alice'); await resources.channelMuting.cache.fetch('alice');
	await createExpiredMutingsHandler(resources, () => now)();
	await resources.userMuting.idle(); await resources.channelMuting.idle();
	expect(await remaining()).toEqual(source);
	expect(source).toEqual({ users: ['m1', 'm2', 'm3'], channels: ['c1', 'c2', 'c3'], renotes: 1 });
	expect([...(await resources.userMuting.muted.fetch('alice'))].sort()).toEqual(['carol', 'dan', 'eve']);
	expect([...(await resources.channelMuting.cache.fetch('alice'))].sort()).toEqual(['equal', 'future', 'null']);
	expect(await resources.redis.get('kvcache:userMutings:alice')).toBe('["carol","dan","eve"]');
	expect(JSON.parse((await resources.redis.get('kvcache:channelMutingChannels:alice'))!)).toEqual(expect.arrayContaining(['equal', 'future', 'null']));
});
test('normal startup installs one source-compatible five minute scheduler and removes obsolete definitions', async () => {
	const pinned = new Queue('pinned-system', baseQueueOptions(database.config.redisForJobQueue, 'pinned-system', 5000));
	try {
		await scheduleExpiredMutingsSource(pinned);
		await queue.upsertJobScheduler('obsolete-expiry', { pattern: '* * * * *' }, { name: 'obsolete-expiry', data: {} });
		const duplicate = await connectResources(database.config, createLogger('expiry-duplicate', () => {})); await duplicate.close();
		const expected = (await pinned.getJobSchedulers()).find(row => row.name === 'checkExpiredMutings')!;
		const schedules = await queue.getJobSchedulers();
		const current = schedules.find(row => row.name === 'checkExpiredMutings')!;
		const { data, ...template } = current.template!;
		expect(data).toEqual({ schemaVersion: 1 });
		expect({ name: current.name, pattern: current.pattern, template }).toEqual({ name: expected.name, pattern: expected.pattern, template: expected.template });
		expect(schedules.filter(row => row.name === current.name)).toHaveLength(1);
		expect(schedules.some(row => row.key === 'obsolete-expiry')).toBe(false);
	} finally {
 await pinned.obliterate({ force: true }); await pinned.close(); 
}
});
test.each(['muting', 'channel_muting'])('real worker preserves %s DB failure, retains failed job and retries without duplicating completed deletion', async table => {
	await seed(Date.now() - 10000);
	await resources.dataSource.query(`CREATE FUNCTION expiry_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'expiry injected failure'; END $$`);
	await resources.dataSource.query(`CREATE TRIGGER expiry_fail BEFORE DELETE ON ${table} FOR EACH ROW EXECUTE FUNCTION expiry_fail()`);
	const stop = await startQueueWorkers(resources, database.config, error => {
 throw error; 
});
	try {
		const job = await queue.add('checkExpiredMutings', {});
		await vi.waitFor(async () => expect(await job.getState()).toBe('failed'));
		expect(job.opts.attempts).toBe(0);
		const failed = await remaining();
		expect(failed.users).toEqual(table === 'muting' ? ['m0', 'm1', 'm2', 'm3'] : ['m3']);
		expect(failed.channels).toEqual(['c0', 'c1', 'c2', 'c3']);
		await resources.dataSource.query(`DROP TRIGGER expiry_fail ON ${table}`);
		await resources.dataSource.query('DROP FUNCTION expiry_fail()');
		await job.retry();
		await vi.waitFor(async () => expect(await job.getState()).toBe('completed'));
		expect(await remaining()).toEqual({ users: ['m3'], channels: ['c3'], renotes: 1 });
		const unsupported = await queue.add('bakeBufferedReactions', {});
		await vi.waitFor(async () => expect(await unsupported.getState()).toBe('failed'));
	} finally {
		await stop();
		await resources.dataSource.query(`DROP TRIGGER IF EXISTS expiry_fail ON ${table}`);
		await resources.dataSource.query('DROP FUNCTION IF EXISTS expiry_fail()');
	}
});

test('cache-only Redis loss does not turn committed deletion into failed work; retry cannot refresh users with no expired rows', async () => {
	await seed(Date.now() - 10000);
	const redis = new Redis({ ...database.config.redis, lazyConnect: true, maxRetriesPerRequest: 0, enableOfflineQueue: false });
	redis.on('error', () => {});
	await redis.connect();
	await redis.ping();
	redis.disconnect(false);
	const detached: Promise<unknown>[] = [];
	const sourceErrors: unknown[] = [];
	const refreshSource = (id: string) => {
		const task = redis.set(`source-refresh:${id}`, '[]').then(() => {}).catch(error => {
 sourceErrors.push(error); 
});
		detached.push(task); return task;
	};
	await expiredMutingsSource(resources.dataSource.manager, Date.now(), refreshSource, refreshSource)();
	await Promise.all(detached);
	expect(sourceErrors).toHaveLength(2);
	expect(await remaining()).toEqual({ users: ['m3'], channels: ['c3'], renotes: 1 });
	await resources.dataSource.query('TRUNCATE muting, renote_muting, channel_muting');
	await seed(Date.now() - 10000);
	const failures: unknown[] = [];
	const logger = { info() {}, error(_event: string, fields?: Record<string, unknown>) {
 failures.push(fields?.error); 
} };
	const userMuting = openUserMuting({ dataSource: resources.dataSource, redis, logger }, database.config);
	const store = createChannelMuteStore(resources.dataSource.manager);
	const channelMuting = createChannelMuteRuntime({ store, id: database.config.id,
		cache: createChannelMuteCache({ redis, events: { register: () => () => {} }, read: store.read, onError: error => failures.push(error) }),
		publish: async () => {}, onError: error => failures.push(error),
	});
	const stop = await startQueueWorkers({ ...resources, userMuting, channelMuting }, database.config, error => {
 throw error; 
});
	try {
		const job = await queue.add('checkExpiredMutings', {});
		await vi.waitFor(async () => expect(await job.getState()).toBe('completed'));
		await userMuting.idle(); await channelMuting.idle();
		expect(await remaining()).toEqual({ users: ['m3'], channels: ['c3'], renotes: 1 });
		expect(failures).toHaveLength(2);
		const again = await queue.add('checkExpiredMutings', {});
		await vi.waitFor(async () => expect(await again.getState()).toBe('completed'));
		await userMuting.idle(); await channelMuting.idle();
		expect(failures).toHaveLength(2);
	} finally {
 await stop(); await userMuting.close(); await channelMuting.close(); 
}
});
