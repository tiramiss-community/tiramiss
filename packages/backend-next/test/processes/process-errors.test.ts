/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';

async function run(role: string, format: string, extraEnv: NodeJS.ProcessEnv = {}, startup = false, invalid = false) {
	const directory = await mkdtemp(join(tmpdir(), 'process-errors-'));
	const file = join(directory, 'config.yml');
	await writeFile(file, invalid ? 'logging: { format: invalid }' : `url: https://example.test
port: 3000
db: { host: 127.0.0.1, port: 1, db: unused, user: unused, pass: private-password }
redis: { host: 127.0.0.1, port: 1 }
backendNext: { workerCount: 1, startupTimeoutMs: 5000, shutdownTimeoutMs: 1000 }
logging: { format: ${format} }
`);
	const script = `
import { runChild } from ${JSON.stringify(pathToFileURL(resolve('built/entrypoints/run-child.js')).href)};
function faults() {
 setTimeout(() => { void Promise.reject({ password: 'private-password', nested: { cookie: 'placeholder-value', 'api-key': 'placeholder-value', i: 'placeholder-value' }, reason: 'failure' }); }, 0);
 setTimeout(() => { throw new Error('private-password'); }, 5);
}
await runChild(${JSON.stringify(role)}, async () => {
 const keepAlive = setInterval(() => {}, 1000);
 ${startup ? 'faults(); await new Promise(resolve => setTimeout(resolve, 30));' : ''}
 setTimeout(() => { ${startup ? '' : 'faults();'} setTimeout(() => process.kill(process.pid, 'SIGTERM'), 30); }, 0);
 return { async stop() { clearInterval(keepAlive); process.stderr.write('stopped\\n'); } };
});
process.stderr.write('listeners:' + process.listenerCount('unhandledRejection') + ',' + process.listenerCount('uncaughtException') + '\\n');
`;
	try {
		return await new Promise<{ stdout: string; stderr: string; code: number | string }>(done => {
			execFile(process.execPath, ['--input-type=module', '-e', script], {
				env: { ...process.env, NODE_ENV: 'production', MK_QUIET: '', MK_VERBOSE: '', MK_WITH_LOG_TIME: '', MISSKEY_CONFIG_YML: file, ...extraEnv }, timeout: 10000,
			}, (error, stdout, stderr) => done({ stdout, stderr, code: error ? error.code ?? error.signal ?? 'FAILED' : 0 }));
		});
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

test.each(['http', 'worker'])('real %s child logs both faults and remains alive until normal shutdown', async role => {
	const result = await run(role, 'json');
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(result.stderr).toBe('stopped\nlisteners:0,0\n');
	expect(result.stdout).not.toContain('private-password');
	expect(result.stdout).not.toContain('placeholder-value');
	const records = result.stdout.trim().split('\n').map(line => JSON.parse(line));
	expect(records.filter(record => record.event.startsWith('process.')).map(record => record.event)).toEqual(['process.ready', 'process.unhandled_rejection', 'process.uncaught_exception']);
	expect(records.every(record => record.process === role && Number.isInteger(record.pid))).toBe(true);
});

test('faults during child startup preserve readiness and graceful cleanup', async () => {
	const result = await run('http', 'json', {}, true);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(result.stderr).toBe('stopped\nlisteners:0,0\n');
	const events = result.stdout.trim().split('\n').map(line => JSON.parse(line).event);
	expect(events).toEqual(expect.arrayContaining(['process.unhandled_rejection', 'process.uncaught_exception', 'process.ready']));
	expect(events.indexOf('process.unhandled_rejection')).toBeLessThan(events.indexOf('process.ready'));
	expect(events.indexOf('process.uncaught_exception')).toBeLessThan(events.indexOf('process.ready'));
});

test('pretty uses the configured common formatter for process errors', async () => {
	const result = await run('worker', 'pretty');
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(result.stdout).toMatch(/ERR {2}\d+\t\[worker\]\tprocess.unhandled_rejection/);
	expect(result.stdout).toMatch(/ERR {2}\d+\t\[worker\]\tprocess.uncaught_exception/);
	expect(result.stdout).not.toContain('private-password');
	expect(result.stdout).not.toContain('placeholder-value');
});

test.each([{ MK_QUIET: '1' }, { NODE_ENV: 'test' }])('quiet suppresses both faults without changing normal shutdown: %j', async environment => {
	const result = await run('worker', 'json', environment);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(result.stdout).toBe('');
	expect(result.stderr).toBe('stopped\nlisteners:0,0\n');
});

test('configuration failure keeps startup.failed and the failure exit code', async () => {
	const result = await run('http', 'json', {}, false, true);
	expect(result.code).toBe(1);
	expect(result.stderr).toBe('listeners:0,0\n');
	expect(JSON.parse(result.stdout)).toMatchObject({ event: 'startup.failed', process: 'http', error: { code: 'INVALID_CONFIG' } });
});

test('normal Supervisor entrypoint diagnoses both process faults and still reports child startup failure', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'supervisor-errors-'));
	const config = join(directory, 'config.yml');
	const preload = join(directory, 'inject.mjs');
	await writeFile(config, `url: https://example.test
port: 3000
db: { host: 127.0.0.1, port: 1, db: unused, user: unused, pass: private-password }
redis: { host: 127.0.0.1, port: 1 }
backendNext: { workerCount: 1, startupTimeoutMs: 5000, shutdownTimeoutMs: 1000 }
`);
	// Trigger after the actual Supervisor's first diagnostic, while it is still awaiting child readiness.
	await writeFile(preload, `
if (!process.argv.includes('--supervised')) {
 const write = process.stdout.write.bind(process.stdout);
 let injected = false;
 process.stdout.write = (...args) => {
  if (!injected) {
   injected = true;
   setTimeout(() => { void Promise.reject({ password: 'private-password' }); }, 0);
   setTimeout(() => { throw new Error('private-password'); }, 5);
  }
  return write(...args);
 };
}
`);
	try {
		const result = await new Promise<{ stdout: string; stderr: string; code: number | string }>(done => {
			execFile(process.execPath, ['--import', preload, resolve('built/entrypoints/supervisor.js')], {
				env: { ...process.env, NODE_ENV: 'production', MK_QUIET: '', MISSKEY_CONFIG_YML: config }, timeout: 15000,
			}, (error, stdout, stderr) => done({ stdout, stderr, code: error ? error.code ?? error.signal ?? 'FAILED' : 0 }));
		});
		expect(result.code).toBe(1);
		expect(result.stderr).toBe('');
		expect(result.stdout).not.toContain('private-password');
	expect(result.stdout).not.toContain('placeholder-value');
		const records = result.stdout.trim().split('\n').map(line => JSON.parse(line));
		expect(records.filter(record => record.process === 'supervisor').map(record => record.event)).toEqual(expect.arrayContaining(['process.unhandled_rejection', 'process.uncaught_exception', 'supervisor.stopped']));
		expect(records.some(record => record.event === 'startup.failed' && record.process !== 'supervisor')).toBe(true);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('logging off suppresses process diagnostics and preserves graceful exit', async () => {
	const result = await run('http', 'json, level: off');
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(result.stdout).toBe('');
	expect(result.stderr).toBe('stopped\nlisteners:0,0\n');
});
