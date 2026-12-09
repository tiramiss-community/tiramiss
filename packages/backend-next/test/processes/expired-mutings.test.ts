/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { Queue } from 'bullmq';
import { MiUser, MiMuting, MiChannel, MiChannelMuting } from 'backend-upstream/entities';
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
	await source.getRepository(MiUser).insert(['alice', 'bob'].map(id => ({ id, username: id, usernameLower: id })));
	await source.getRepository(MiChannel).insert({ id: 'channel', userId: 'alice', name: 'channel' });
});
afterAll(async () => {
	await queue?.obliterate({ force: true }); await queue?.close(); await source?.destroy(); await database?.close();
});
test.each(['muting', 'channel_muting'])('normal worker SIGTERM waits for active %s deletion, restart accepts legacy payload and retains one scheduler', async table => {
	await queue.obliterate({ force: true });
	await source.query('TRUNCATE muting, channel_muting');
	await source.getRepository(MiMuting).insert({ id: 'mute', muterId: 'alice', muteeId: 'bob', expiresAt: new Date(0) });
	await source.getRepository(MiChannelMuting).insert({ id: 'channel-mute', userId: 'alice', channelId: 'channel', expiresAt: new Date(0) });
	const blocker = source.createQueryRunner(); await blocker.connect();
	await blocker.query('SELECT pg_advisory_lock(513)');
	await source.query('CREATE FUNCTION expiry_block() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(513); RETURN OLD; END $$');
	await source.query(`CREATE TRIGGER expiry_block BEFORE DELETE ON ${table} FOR EACH ROW EXECUTE FUNCTION expiry_block()`);
	const file = await configuration({ ...database.config, http: { port: await freePort() }, processes: { ...database.config.processes, shutdownTimeoutMs: 10000 } });
	const child = launch('built/entrypoints/worker.js', file.path);
	try {
		await child.ready;
		const job = await queue.add('checkExpiredMutings', {});
		await vi.waitFor(async () => expect((await source.query("SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = 513 AND NOT granted")).length).toBe(1));
		expect(await job.getState()).toBe('active');
		let exited = false; void child.exit.then(() => {
 exited = true; 
});
		child.child.kill('SIGTERM');
		await new Promise(resolve => setTimeout(resolve, 150));
		expect(exited).toBe(false);
		await blocker.query('SELECT pg_advisory_unlock(513)');
		expect((await child.exit).code, child.output()).toBe(0);
		expect(await source.getRepository(MiMuting).count()).toBe(0);
		expect(await source.getRepository(MiChannelMuting).count()).toBe(0);
		expect(await job.getState()).toBe('completed');
		const queued = await queue.add('checkExpiredMutings', {});
		const restarted = launch('built/entrypoints/worker.js', file.path);
		try {
			await restarted.ready;
			await vi.waitFor(async () => expect(await queued.getState()).toBe('completed'));
			expect((await queue.getJobSchedulers()).filter(row => row.name === 'checkExpiredMutings')).toHaveLength(1);
			restarted.child.kill('SIGTERM'); expect((await restarted.exit).code, restarted.output()).toBe(0);
		} finally {
 await restarted.close(); 
}
	} finally {
		await blocker.query('SELECT pg_advisory_unlock(513)'); await blocker.release(); await child.close(); await file.close();
		await source.query(`DROP TRIGGER expiry_block ON ${table}`); await source.query('DROP FUNCTION expiry_block()');
	}
});
