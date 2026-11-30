/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { MiMeta, MiNote, MiUser } from 'backend-upstream/entities';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { createTestDatabase } from '../helpers/database.js';
import { configuration, freePort, launch } from '../helpers/process.js';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let source: ReturnType<typeof createDataSource>;
let queue: Queue;
let redis: Redis;
const ids = createIdCodec('aidx');
const key = 'cleanRemoteNotes:cursor';
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	source = await createDataSource(database.config.database).initialize();
	queue = new Queue('system', baseQueueOptions(database.config.redisForJobQueue, 'system', 5000));
	redis = new Redis(database.config.redis);
	await source.getRepository(MiUser).insert({ id: 'remote', host: 'remote.test', username: 'remote', usernameLower: 'remote' });
	await source.getRepository(MiMeta).insert({ id: 'x', enableRemoteNotesCleaning: true, remoteNotesCleaningMaxProcessingDurationInMinutes: 0 });
});
afterAll(async () => {
	await queue?.obliterate({ force: true }); await queue?.close(); await redis?.quit(); await source?.destroy(); await database?.close();
});

test('normal worker preserves a duration-limited cursor across stop/start, resumes, then scans earlier roots next run', async () => {
	const earlier = ids.newId(Date.now() - 200 * 86400000);
	const later = ids.newId(Date.now() - 100 * 86400000);
	await source.getRepository(MiNote).insert([earlier, later].map(id => ({ id, userId: 'remote', userHost: 'remote.test', visibility: 'public' as const })));
	await redis.set(key, earlier);
	const file = await configuration({ ...database.config, http: { port: await freePort() } });
	let child: ReturnType<typeof launch> | undefined;
	try {
		child = launch('built/entrypoints/worker.js', file.path);
		await child.ready;
		const timed = await queue.add('cleanRemoteNotes', {});
		await vi.waitFor(async () => expect(await timed.getState()).toBe('completed'));
		expect((await queue.getJob(timed.id!))?.returnvalue).toMatchObject({ cursor: earlier, deletedCount: 0 });
		expect((await queue.getJob(timed.id!))?.progress).toBe(100);
		expect((await queue.getJobLogs(timed.id!)).logs).toContain(`Resuming remote notes cleanup from ${earlier}`);
		child.child.kill('SIGTERM');
		expect((await child.exit).code, child.output()).toBe(0);
		await child.close(); child = undefined;
		expect(await redis.get(key)).toBe(earlier);
		await source.getRepository(MiMeta).update('x', { remoteNotesCleaningMaxProcessingDurationInMinutes: 1 });
		const resumed = await queue.add('cleanRemoteNotes', {});
		child = launch('built/entrypoints/worker.js', file.path);
		await child.ready;
		await vi.waitFor(async () => expect(await resumed.getState()).toBe('completed'));
		expect((await queue.getJob(resumed.id!))?.returnvalue).toMatchObject({ cursor: null, deletedCount: 1 });
		expect((await source.getRepository(MiNote).find()).map(row => row.id)).toEqual([earlier]);
		expect(await redis.get(key)).toBeNull();
		const next = await queue.add('cleanRemoteNotes', {});
		await vi.waitFor(async () => expect(await next.getState()).toBe('completed'));
		expect((await queue.getJob(next.id!))?.returnvalue).toMatchObject({ cursor: null, deletedCount: 1 });
		expect(await source.getRepository(MiNote).count()).toBe(0);
		expect((await queue.getJobSchedulers()).filter(row => row.name === 'cleanRemoteNotes')).toHaveLength(1);
		child.child.kill('SIGTERM');
		expect((await child.exit).code, child.output()).toBe(0);
	} finally {
		await child?.close(); await file.close();
	}
});

test('HTTP-only startup registers the daily job and does not start a worker', async () => {
	await queue.removeJobScheduler('cleanRemoteNotes');
	const file = await configuration({ ...database.config, http: { port: await freePort() } });
	const child = launch('built/entrypoints/http.js', file.path);
	try {
		await child.ready;
		expect((await queue.getJobSchedulers()).filter(row => row.name === 'cleanRemoteNotes')).toHaveLength(1);
		const job = await queue.add('cleanRemoteNotes', {});
		await new Promise(resolve => setTimeout(resolve, 100));
		expect(await job.getState()).toBe('waiting');
		await job.remove();
		child.child.kill('SIGTERM');
		expect((await child.exit).code, child.output()).toBe(0);
	} finally {
		await child.close(); await file.close();
	}
});
