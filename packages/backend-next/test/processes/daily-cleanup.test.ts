/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { Queue } from 'bullmq';
import { MiMeta, MiUser, MiUserIp, MiAntenna, MiReversiGame } from 'backend-upstream/entities';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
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
	await source.getRepository(MiMeta).insert({ id: 'x' });
	await source.getRepository(MiUser).insert([{ id: 'u1', username: 'u1', usernameLower: 'u1' }, { id: 'u2', username: 'u2', usernameLower: 'u2' }]);
});
afterAll(async () => {
	await queue?.obliterate({ force: true });
	await queue?.close();
	await source?.destroy();
	await database?.close();
});
test.each(['user_ip', 'antenna', 'reversi_game'])('normal worker SIGTERM drains non-awaited %s work before releasing DB', async (table) => {
	await queue.obliterate({ force: true });
	await source.query('TRUNCATE user_ip, antenna, reversi_game CASCADE');
	const now = Date.now();
	await source.getRepository(MiUserIp).insert({ userId: 'u1', ip: '192.0.2.1', createdAt: new Date(now - 100 * 86400000) });
	await source.getRepository(MiAntenna).insert({ id: 'a', name: 'a', userId: 'u1', src: 'all', withFile: false, lastUsedAt: new Date(0), isActive: true });
	await source.getRepository(MiReversiGame).insert({ id: createIdCodec('aidx').newId(now - 86400000), user1Id: 'u1', user2Id: 'u2', map: [], bw: 'random' });
	const blocker = source.createQueryRunner();
	await blocker.connect();
	await blocker.query('SELECT pg_advisory_lock(514)');
	await source.query("CREATE OR REPLACE FUNCTION daily_cleanup_block() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(514); IF TG_OP = 'UPDATE' THEN RETURN NEW; ELSE RETURN OLD; END IF; END $$");
	await source.query(`CREATE TRIGGER daily_cleanup_block BEFORE ${table === 'antenna' ? 'UPDATE' : 'DELETE'} ON ${table} FOR EACH ROW EXECUTE FUNCTION daily_cleanup_block()`);
	const file = await configuration({ ...database.config, http: { port: await freePort() }, processes: { ...database.config.processes, shutdownTimeoutMs: 10000 } });
	const child = launch('built/entrypoints/worker.js', file.path);
	try {
		await child.ready;
		const job = await queue.add('clean', {});
		await vi.waitFor(async () => expect(await job.getState()).toBe('completed'));
		await vi.waitFor(async () => expect((await source.query("SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = 514 AND NOT granted")).length).toBe(1));
		let exited = false;
		void child.exit.then(() => {
			exited = true;
		});
		child.child.kill('SIGTERM');
		await new Promise(resolve => setTimeout(resolve, 150));
		expect(exited).toBe(false);
		await blocker.query('SELECT pg_advisory_unlock(514)');
		expect((await child.exit).code, child.output()).toBe(0);
		expect(await source.getRepository(MiUserIp).count()).toBe(0);
		expect((await source.getRepository(MiAntenna).findOneByOrFail({ id: 'a' })).isActive).toBe(false);
		expect(await source.getRepository(MiReversiGame).count()).toBe(0);
	} finally {
		await blocker.query('SELECT pg_advisory_unlock(514)');
		await blocker.release();
		await child.close();
		await file.close();
		await source.query(`DROP TRIGGER daily_cleanup_block ON ${table}`);
	}
});
