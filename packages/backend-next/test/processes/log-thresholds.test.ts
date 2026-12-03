/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { appendFile } from 'node:fs/promises';
import { dump } from 'js-yaml';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { Queue } from 'bullmq';
import { MiMeta } from 'backend-upstream/entities';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { createTestDatabase } from '../helpers/database.js';
import { configuration, freePort, launch } from '../helpers/process.js';
import type { LoggingConfig } from '../../src/config/logging.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let source: ReturnType<typeof createDataSource>;
let queue: Queue;
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	source = await createDataSource(database.config.database).initialize();
	await source.getRepository(MiMeta).insert({ id: 'x' });
	queue = new Queue('system', baseQueueOptions(database.config.redisForJobQueue, 'system', 5000));
});
afterAll(async () => {
	await queue?.obliterate({ force: true });
	await queue?.close();
	await source?.destroy();
	await database?.close();
});

function records(output: string) {
	return output.split('\n').flatMap(line => {
		try {
			const value = JSON.parse(line);
			return typeof value.event === 'string' ? [value] : [];
		} catch {
			return [];
		}
	});
}

async function configured(logging: LoggingConfig) {
	const file = await configuration({ ...database.config, http: { port: await freePort() }, processes: { ...database.config.processes, shutdownTimeoutMs: 5000 } });
	await appendFile(file.path, dump({ logging }));
	return file;
}

test.each([
	{ level: 'off' as const },
	{ level: 'off' as const, domains: { worker: 'info' as const } },
])('normal worker applies loaded %j to readiness and actual job logs without changing execution', async logging => {
	const file = await configured(logging);
	// Keep NODE_ENV explicit: this checks production defaults/configuration, not upstream's test-mode envOption.
	const child = launch('built/entrypoints/worker.js', file.path, { NODE_ENV: 'production' });
	try {
		await child.ready;
		const job = await queue.add('clean', {});
		await vi.waitFor(async () => expect(await job.getState()).toBe('completed'));
		child.child.kill('SIGTERM');
		expect((await child.exit).code, child.output()).toBe(0);
		const output = records(child.output());
		if (logging.domains) {
			expect(output.map(record => record.event)).toContain('process.ready');
			expect(output.map(record => record.event)).toContain('daily-cleanup.completed');
			expect(output.every(record => record.process === 'worker' && record.pid === child.child.pid)).toBe(true);
		} else {
			expect(output).toEqual([]);
		}
	} finally {
		await child.close();
		await file.close();
	}
});

test('normal Supervisor and both child roles independently read the same configured domains', async () => {
	const file = await configured({ level: 'off', domains: { worker: 'info' } });
	const child = launch('built/entrypoints/supervisor.js', file.path, { NODE_ENV: 'production' });
	try {
		await child.ready;
		child.child.kill('SIGTERM');
		expect((await child.exit).code, child.output()).toBe(0);
		const output = records(child.output());
		expect(output.map(record => record.event)).toContain('process.ready');
		expect(output.every(record => record.process === 'worker' && record.pid !== child.child.pid)).toBe(true);
	} finally {
		await child.close();
		await file.close();
	}
});

test.each(['http', 'worker', 'supervisor'])('%s rejects invalid level before connecting and reports only safe bootstrap fields', async role => {
	const file = await configured({ level: 'password=private-config-value' as never });
	const child = launch(`built/entrypoints/${role}.js`, file.path, { NODE_ENV: 'production' });
	try {
		expect((await child.exit).code).toBe(1);
		expect(child.output()).not.toContain('private-config-value');
		expect(records(child.output())).toEqual([expect.objectContaining({ event: 'startup.failed', process: role, error: { name: 'DiagnosticError', code: 'INVALID_CONFIG', details: { field: 'logging.level' } } })]);
	} finally {
		await child.close();
		await file.close();
	}
});
