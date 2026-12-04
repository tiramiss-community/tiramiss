/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';

async function run(format: string | undefined, extraEnv: NodeJS.ProcessEnv = {}) {
	const directory = await mkdtemp(join(tmpdir(), 'logging-format-'));
	const file = join(directory, 'config.yml');
	await writeFile(file, `url: https://example.test
port: 3000
db: { host: 127.0.0.1, port: 1, db: unused, user: unused, pass: private-password }
redis: { host: 127.0.0.1, port: 1 }
backendNext: { workerCount: 1, startupTimeoutMs: 10000, shutdownTimeoutMs: 5000 }
${format === undefined ? '' : `logging: { format: ${format} }`}
`);
	try {
		return await new Promise<{ stdout: string; stderr: string; code: number | string }>(done => {
			execFile(process.execPath, [resolve('built/entrypoints/supervisor.js')], {
				env: { ...process.env, NODE_ENV: 'production', MK_QUIET: '', MK_VERBOSE: '', MK_WITH_LOG_TIME: '', MISSKEY_CONFIG_YML: file, ...extraEnv },
				timeout: 20000,
			}, (error, stdout, stderr) => done({ stdout, stderr, code: error ? error.code ?? error.signal ?? 'FAILED' : 0 }));
		});
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

test.each(['json', undefined])('normal Supervisor and children retain JSON diagnostics with format %j', async format => {
	const result = await run(format);
	expect(result.code).toBe(1);
	expect(result.stdout).not.toContain('private-password');
	const records = result.stdout.trim().split('\n').map(line => JSON.parse(line));
	expect(records.some(record => record.event === 'startup.failed' && ['http', 'worker'].includes(record.process))).toBe(true);
	expect(records.some(record => record.process === 'supervisor')).toBe(true);
	expect(records.every(record => Number.isInteger(record.pid))).toBe(true);
});

test.each(['', '1'])('normal Supervisor and children select pretty diagnostics in piped production stdout, with time %j', async time => {
	const result = await run('pretty', { MK_WITH_LOG_TIME: time });
	expect(result.code).toBe(1);
	expect(result.stdout).not.toContain('private-password');
	expect(result.stdout).not.toContain('\u001b');
	const lines = result.stdout.trim().split('\n');
	const prefix = time ? '\\d\\d:\\d\\d:\\d\\d ' : '';
	expect(lines.every(line => new RegExp(`^${prefix}(ERR |INFO|WARN|VERB) \\d+\\t\\[`).test(line))).toBe(true);
	expect(lines.some(line => /\[(http|worker)\]\tstartup.failed/.test(line))).toBe(true);
	expect(lines.some(line => line.includes('[supervisor]'))).toBe(true);
});

test('invalid format fails during configuration with a safe bootstrap JSON diagnostic', async () => {
	const result = await run('private-invalid-format');
	expect(result.code).toBe(1);
	expect(result.stdout).not.toContain('private-invalid-format');
	expect(JSON.parse(result.stdout)).toMatchObject({ event: 'startup.failed', process: 'supervisor', error: { code: 'INVALID_CONFIG', details: { field: 'logging.format' } } });
});

test('quiet still suppresses pretty startup failures across Supervisor and children', async () => {
	const result = await run('pretty', { MK_QUIET: '1' });
	expect(result.code).toBe(1);
	expect(result.stdout).toBe('');
});
