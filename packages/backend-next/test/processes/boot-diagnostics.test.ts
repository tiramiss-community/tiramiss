/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { fork } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';

async function run(entry: string, logging = '{ level: debug }', extraEnv: NodeJS.ProcessEnv = {}, invalid = false) {
	const directory = await mkdtemp(join(tmpdir(), 'boot-diagnostics-578-'));
	const file = join(directory, 'config.yml');
	await writeFile(file, invalid ? 'url: bad' : `url: https://example.test
port: 3000
db: { host: 127.0.0.1, port: 1, db: unused, user: unused, pass: private-password-578 }
redis: { host: 127.0.0.1, port: 1, pass: private-redis-578 }
backendNext: { workerCount: 2, startupTimeoutMs: 10000, shutdownTimeoutMs: 5000 }
logging: ${logging}
`);
	try {
		const result = await new Promise<{ stdout: string; code: number | null }>((done, reject) => {
			// Even standalone HTTP/worker has IPC here; only Supervisor's explicit argument suppresses repetition.
			const child = fork(resolve(`built/entrypoints/${entry}.js`), [], {
				stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
				env: { ...process.env, NODE_ENV: 'production', MK_QUIET: '', MK_VERBOSE: '', MK_WITH_LOG_TIME: '', SECRET_TOKEN: 'private-environment-578', MISSKEY_CONFIG_YML: file, ...extraEnv },
			});
			let stdout = '';
			child.stdout!.on('data', bytes => {
				stdout += bytes.toString();
			});
			child.stderr!.resume();
			const timer = setTimeout(() => {
				child.kill('SIGKILL');
				reject(new Error('boot diagnostic process deadline'));
			}, 20000);
			child.once('error', reject);
			child.once('close', code => {
				clearTimeout(timer);
				done({ stdout, code });
			});
		});
		const records: Record<string, unknown>[] = logging.includes('pretty') ? [] : result.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
		return { ...result, records };
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

test.each(['supervisor', 'http', 'worker'])('%s logs boot facts once, before dependency failure, with the owning process identity', async entry => {
	const result = await run(entry);
	expect(result.code).toBe(1);
	const boot = result.records.filter(record => String(record.event).startsWith('boot.'));
	expect(boot.map(record => record.event)).toEqual(['boot.environment', 'boot.machine.hostname', 'boot.machine.platform', 'boot.machine.resources', 'boot.nodejs']);
	expect(boot.every(record => record.process === entry && typeof record.pid === 'number')).toBe(true);
	expect(result.stdout).not.toMatch(/private-(password|redis|environment)-578/);
	const startupFailures = result.records.filter(record => record.event === 'startup.failed');
	if (entry === 'supervisor') {
		expect(boot.filter(record => ['http', 'worker'].includes(String(record.process)))).toEqual([]);
		const childFailures = startupFailures.filter(record => ['http', 'worker'].includes(String(record.process)));
		expect(childFailures.length).toBeGreaterThan(0);
		expect(childFailures.every(record => record.pid !== boot[0].pid)).toBe(true);
	} else {
		expect(startupFailures.some(record => record.process === entry && record.pid === boot[0].pid)).toBe(true);
	}
});

test('boot domains control output independently of the process domain', async () => {
	const result = await run('supervisor', '{ level: off, domains: { "core.boot.machine": debug } }');
	expect(result.code).toBe(1);
	expect(result.records.map(record => record.event)).toEqual(['boot.machine.hostname', 'boot.machine.platform', 'boot.machine.resources']);
});

test('pretty boot facts use the configured format and production info threshold', async () => {
	const result = await run('supervisor', '{ format: pretty }');
	expect(result.code).toBe(1);
	expect(result.stdout).toContain('[supervisor]\tboot.environment');
	expect(result.stdout).toContain('[supervisor]\tboot.nodejs');
	expect(result.stdout).not.toContain('boot.machine.');
});

test.each([{ MK_QUIET: '1' }, { NODE_ENV: 'test' }])('quiet boot has no output: %j', async env => {
	const result = await run('supervisor', '{ level: debug }', env);
	expect(result.code).toBe(1);
	expect(result.stdout).toBe('');
});

test('invalid config emits only the existing safe startup failure', async () => {
	const result = await run('supervisor', '{ level: debug }', {}, true);
	expect(result.code).toBe(1);
	expect(result.records).toHaveLength(1);
	expect(result.records[0].event).toBe('startup.failed');
});
