/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';

async function launch(role: string, format: string, shutdownMs: number) {
	const directory = await mkdtemp(join(tmpdir(), 'log-output-'));
	const path = join(directory, 'config.yml');
	await writeFile(path, `url: https://example.test
port: 3000
${role === 'supervisor-bootstrap' ? `pidFile: ${directory}` : ''}
db: { host: 127.0.0.1, port: 1, db: unused, user: unused, pass: unused }
redis: { host: 127.0.0.1, port: 1 }
backendNext: { workerCount: 1, startupTimeoutMs: 10000, shutdownTimeoutMs: ${shutdownMs} }
logging: { format: ${format} }
`);
	const child = fork(resolve('test/fixtures/log-output.mjs'), [], {
		env: { ...process.env, NODE_ENV: 'production', MK_QUIET: '', MK_VERBOSE: '', MISSKEY_CONFIG_YML: path, LOG_OUTPUT_ROLE: role.startsWith('supervisor') ? 'supervisor' : role },
		stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
	});
	const exit = once(child, 'exit');
	let error = '';
	child.stderr!.on('data', chunk => {
		error += chunk;
	});
	return {
		child, exit, error: () => error,
		async close() {
			if (child.exitCode === null && child.signalCode === null) {
				child.kill('SIGKILL');
			}
			await exit;
			child.stdout!.destroy();
			await rm(directory, { recursive: true, force: true });
		},
	};
}

test.each(['http', 'worker'].flatMap(role => ['json', 'pretty'].map(format => ({ role, format }))))('$role keeps all $format shutdown logs when the reader resumes', async ({ role, format }) => {
	const instance = await launch(role, format, 3000);
	try {
		await once(instance.child, 'message');
		instance.child.kill('SIGTERM');
		await new Promise(resolve => setTimeout(resolve, 100));
		let output = '';
		instance.child.stdout!.on('data', chunk => {
			output += chunk;
		});
		const closed = once(instance.child.stdout!, 'end');
		expect(await instance.exit, instance.error()).toEqual([0, null]);
		await closed;
		const lines = output.trim().split('\n');
		expect(lines).toHaveLength(260);
		if (format === 'json') {
			expect(lines.slice(0, 3).map(line => JSON.parse(line).event)).toEqual(['boot.environment', 'boot.nodejs', 'process.ready']);
			expect(lines.slice(3, -1).map(line => JSON.parse(line).index)).toEqual(Array.from({ length: 256 }, (_, index) => index));
			expect(JSON.parse(lines.at(-1)!)).toMatchObject({ event: 'shutdown.complete' });
		} else {
			expect(lines[0]).toContain('boot.environment');
			expect(lines[1]).toContain('boot.nodejs');
			expect(lines[2]).toContain('process.ready');
			expect(lines.slice(3, -1).map(line => JSON.parse(line.slice(line.indexOf('{'))).index)).toEqual(Array.from({ length: 256 }, (_, index) => index));
			expect(lines.at(-1)).toContain('shutdown.complete');
		}
	} finally {
		await instance.close();
	}
});

test.each(['http', 'worker', 'supervisor', 'supervisor-bootstrap'].flatMap(role => ['json', 'pretty'].map(format => ({ role, format }))))('$role exits despite a permanently blocked $format stdout pipe', async ({ role, format }) => {
	const instance = await launch(role, format, 250);
	try {
		let started = Date.now();
		if (!role.startsWith('supervisor')) {
			await once(instance.child, 'message');
			started = Date.now();
			instance.child.kill('SIGTERM');
		}
		// Keep stdout paused throughout: the real writable handle must not hold the process alive.
		const guard = setTimeout(() => instance.child.kill('SIGKILL'), 15000);
		try {
			expect(await instance.exit, instance.error()).toEqual([1, null]);
			expect(Date.now() - started).toBeLessThan(role === 'supervisor' ? 5000 : 1500);
		} finally {
			clearTimeout(guard);
		}
	} finally {
		await instance.close();
	}
});
