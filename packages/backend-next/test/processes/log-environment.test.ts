/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createServer } from 'node:http';
import { once } from 'node:events';
import { appendFile } from 'node:fs/promises';
import { dump } from 'js-yaml';
import { Queue } from 'bullmq';
import { MiMeta } from 'backend-upstream/entities';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { userWebhookJob } from '../../src/platform/job-queue/user-webhook.js';
import { createTestDatabase } from '../helpers/database.js';
import { configuration, freePort, launch } from '../helpers/process.js';
import type { LoggingConfig } from '../../src/config/logging.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let source: ReturnType<typeof createDataSource>;
let queue: Queue;
let server: ReturnType<typeof createServer>;
let destination: string;
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	source = await createDataSource(database.config.database).initialize();
	await source.getRepository(MiMeta).insert({ id: 'x' });
	queue = new Queue('userWebhookDeliver', baseQueueOptions(database.config.redisForJobQueue, 'userWebhookDeliver', 5000));
	server = createServer(async (request, response) => {
		for await (const _chunk of request) { /* Drain before replying. */ }
		response.writeHead(204).end();
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	destination = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
	await queue?.obliterate({ force: true });
	await queue?.close();
	await source?.destroy();
	await database?.close();
	if (server) {
		await new Promise<void>(resolve => server.close(() => resolve()));
	}
});

function records(output: string): { event: string; level: string; process: string; jobId?: string }[] {
	return output.split('\n').flatMap(line => {
		try {
			return [JSON.parse(line)];
		} catch {
			return [];
		}
	});
}

test.each([
	{ env: { NODE_ENV: 'production' }, logging: { level: 'error' }, visible: false },
	{ env: { NODE_ENV: 'production', MK_VERBOSE: '0' }, logging: { level: 'error' }, visible: true },
	{ env: { NODE_ENV: 'production', MK_VERBOSE: '1' }, logging: { level: 'off' }, visible: false },
	{ env: { NODE_ENV: 'production', MK_VERBOSE: '1' }, logging: { level: 'off', domains: { worker: 'error' } }, visible: true },
	{ env: { NODE_ENV: 'production', MK_VERBOSE: '1', MK_QUIET: 'false' }, logging: { level: 'debug' }, visible: false },
	{ env: { NODE_ENV: 'test', MK_VERBOSE: '1' }, logging: { level: 'debug' }, visible: false },
] satisfies { env: NodeJS.ProcessEnv; logging: LoggingConfig; visible: boolean }[])('normal Supervisor and delivery worker apply $env with $logging', async ({ env, logging, visible }) => {
	const file = await configuration({ ...database.config, outboundHttp: { allowedPrivateNetworks: ['127.0.0.1/32'] }, http: { port: await freePort() }, processes: { ...database.config.processes, shutdownTimeoutMs: 5000 } });
	await appendFile(file.path, dump({ logging }));
	vi.stubEnv('MK_VERBOSE', '1');
	vi.stubEnv('MK_QUIET', '1');
	const child = launch('built/entrypoints/supervisor.js', file.path, env);
	vi.unstubAllEnvs();
	try {
		await child.ready;
		const job = userWebhookJob({ id: 'missing', userId: 'missing', url: destination, secret: 'private-secret' }, { type: 'note', content: { note: {} } }, Date.now(), 'log-environment');
		const stored = await queue.add(job.name, job.data, job.opts);
		await vi.waitFor(async () => expect(await stored.getState()).toBe('completed'));
		if (visible) {
			await vi.waitFor(() => expect(records(child.output()).filter(record => record.event === 'job.completed' && record.jobId === stored.id)).toHaveLength(1));
		}
		child.child.kill('SIGTERM');
		expect((await child.exit).code, child.output()).toBe(0);
		const output = records(child.output());
		if (visible) {
			expect(output).toContainEqual(expect.objectContaining({ level: 'debug', event: 'job.active', process: 'worker', jobId: stored.id }));
			expect(output.some(record => record.process === 'http')).toBe(!logging.domains);
			expect(output.some(record => record.process === 'supervisor')).toBe(!logging.domains);
		} else {
			expect(child.output()).toBe('');
		}
		expect(child.output()).not.toContain('private-secret');
	} finally {
		await child.close();
		await file.close();
	}
});

test.each(['http', 'worker', 'supervisor'])('%s honors quiet before loading invalid configuration', async role => {
	const file = await configuration(database.config);
	await appendFile(file.path, 'logging:\n  level: invalid\n');
	const child = launch(`built/entrypoints/${role}.js`, file.path, { NODE_ENV: 'production', MK_VERBOSE: '1', MK_QUIET: '1' });
	try {
		expect((await child.exit).code).toBe(1);
		expect(child.output()).toBe('');
	} finally {
		await child.close();
		await file.close();
	}
});
