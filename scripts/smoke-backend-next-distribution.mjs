/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const image = process.argv[2] ?? 'backend-next:smoke';
const prefix = `backend-next-smoke-${randomUUID().slice(0, 12)}`;
const network = `${prefix}-network`;
const postgres = `${prefix}-postgres`;
const redis = `${prefix}-redis`;
const directory = await mkdtemp(join(tmpdir(), 'backend-next-distribution-'));
const containers = [];
let networkCreated = false;

async function docker(...args) {
	const result = await execute('docker', args, { timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
	return (args[0] === 'logs' ? result.stdout + result.stderr : result.stdout).trim();
}

async function waitFor(check, label) {
	const deadline = Date.now() + 60000;
	while (Date.now() < deadline) {
		if (await check()) {
			return;
		}
		await setTimeout(250);
	}
	throw new Error(`Timed out waiting for ${label}`);
}

async function state(name) {
	return JSON.parse(await docker('inspect', '--format', '{{json .State}}', name));
}

async function database(sql) {
	return docker('exec', postgres, 'psql', '-U', 'postgres', '-d', 'smoke', '-v', 'ON_ERROR_STOP=1', '-Atc', sql);
}

async function databaseSnapshot() {
	// pg_dump 18 adds a random psql restrict token; it is not database state.
	const dump = (await docker('exec', postgres, 'pg_dump', '-U', 'postgres', '-d', 'smoke', '--no-owner', '--no-privileges'))
		.replace(/^\\(?:un)?restrict .*$/gm, '');
	return createHash('sha256').update(dump).digest('hex');
}

async function create(name, commands = [], socket = false) {
	const config = join(directory, `${name}.yml`);
	await writeFile(config, `url: http://example.test
${socket ? 'socket: /tmp/backend-next-smoke.sock\nchmodSocket: "600"' : 'port: 3000'}
db:
  host: ${postgres}
  port: 5432
  db: smoke
  user: postgres
  pass: distribution-smoke-only
redis:
  host: ${redis}
  port: 6379
backendNext:
  workerCount: 2
  startupTimeoutMs: 30000
  shutdownTimeoutMs: 10000
`);
	await docker('create', '--name', name, '--network', network, '-e', 'MISSKEY_CONFIG_YML=smoke.yml', image, ...commands);
	containers.push(name);
	await docker('cp', config, `${name}:/misskey/.config/smoke.yml`);
	return name;
}

async function oneShot(label, commands, expected = 0) {
	const name = await create(`${prefix}-${label}`, commands);
	await docker('start', '--attach', name).catch(error => {
		if (error.code !== expected) {
			throw error;
		}
	});
	const result = await state(name);
	assert.equal(result.Status, 'exited');
	assert.equal(result.ExitCode, expected, await docker('logs', name));
	return name;
}

async function rejectStartup(label, commands, diagnostic) {
	const before = await databaseSnapshot();
	const name = await oneShot(label, commands, 1);
	const logs = await docker('logs', name);
	assert.ok(logs.includes(diagnostic), logs);
	assert.ok(!logs.includes('process.ready') && !logs.includes('supervisor.ready'), logs);
	assert.equal(await databaseSnapshot(), before, 'Normal startup modified the database');
}

async function runProcess(label, commands, socket = false) {
	const name = await create(`${prefix}-${label}`, commands, socket);
	await docker('start', name);
	const event = commands.length === 0 ? 'supervisor.ready' : 'process.ready';
	await waitFor(async () => {
		const logs = await docker('logs', name);
		assert.ok((await state(name)).Running, logs);
		return logs.includes(`"event":"${event}"`);
	}, `${label} ready`);
	if (commands[0] !== 'start:worker') {
		if (socket) {
			await docker('exec', name, 'node', '--input-type=module', '-e', `
import assert from 'node:assert/strict';
import { request } from 'node:http';
const status = await new Promise((resolve, reject) => {
  const req = request({ socketPath: '/tmp/backend-next-smoke.sock', path: '/api/not-implemented' }, response => {
    response.resume();
    resolve(response.statusCode);
  });
  req.on('error', reject);
  req.end();
});
assert.equal(status, 404);
`);
		} else {
			await docker('exec', name, 'node', '--input-type=module', '-e', `
import assert from 'node:assert/strict';
assert.equal((await fetch('http://127.0.0.1:3000/api/not-implemented')).status, 404);
const asset = await fetch('http://127.0.0.1:3000/static-assets/favicon.png');
assert.equal(asset.status, 200);
assert.ok((await asset.arrayBuffer()).byteLength > 0);
`);
		}
	}
	await docker('stop', '--time', '20', name);
	assert.equal((await state(name)).ExitCode, 0, await docker('logs', name));
	console.log(`PASS ${label}: ready, request/worker, SIGTERM exit 0`);
}

try {
	await docker('run', '--rm', '--entrypoint', 'node', image, '--input-type=module', '-e', `
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { entities } from 'backend-upstream/entities';
import { migrations } from 'backend-upstream/migrations';
assert.ok(entities.length > 0 && migrations.length > 0);
assert.ok(!existsSync('/misskey/packages/backend'));
assert.ok(!existsSync('/misskey/packages/backend-next/src'));
assert.ok(!existsSync('/misskey/.config/default.yml'));
assert.notEqual(process.getuid(), 0);
`);
	await docker('network', 'create', network);
	networkCreated = true;
	for (const [name, args] of [
		[postgres, ['-e', 'POSTGRES_USER=postgres', '-e', 'POSTGRES_PASSWORD=distribution-smoke-only', '-e', 'POSTGRES_DB=smoke', '--health-cmd', 'pg_isready -U postgres -d smoke', 'postgres:18']],
		[redis, ['--health-cmd', 'redis-cli ping', 'redis:8', 'redis-server', '--save', '', '--appendonly', 'no']],
	]) {
		await docker('run', '--detach', '--name', name, '--network', network, '--health-interval', '1s', '--health-timeout', '3s', '--health-retries', '30', ...args);
		containers.push(name);
		await waitFor(async () => (await state(name)).Health?.Status === 'healthy', `${name} healthy`);
	}
	for (const [label, command] of [['supervisor', []], ['http', ['start:http']], ['worker', ['start:worker']]]) {
		await rejectStartup(`empty-${label}`, command, 'MIGRATION_HISTORY_MISSING');
	}
	console.log('PASS missing history: all normal entrypoints reject without database writes');
	await oneShot('migrate', ['migrate']);
	await oneShot('check-migrations', ['check-migrations']);
	await oneShot('check-schema', ['check-schema']);
	await oneShot('check-connect', ['check:connect']);
	console.log('PASS explicit migrate and distribution check commands');
	const [history] = JSON.parse(await database('SELECT json_agg(row_to_json(m)) FROM (SELECT * FROM backend_internal.migrations ORDER BY id DESC LIMIT 1) m'));
	await database(`DELETE FROM backend_internal.migrations WHERE id = ${Number(history.id)}`);
	for (const [label, command] of [['supervisor', []], ['http', ['start:http']], ['worker', ['start:worker']]]) {
		await rejectStartup(`pending-${label}`, command, 'PENDING_MIGRATIONS');
	}
	await database(`INSERT INTO backend_internal.migrations (id, timestamp, name) VALUES (${Number(history.id)}, ${Number(history.timestamp)}, '${history.name.replaceAll("'", "''")}')`);
	console.log('PASS pending history: all normal entrypoints reject without database writes');
	await runProcess('supervisor-tcp', []);
	await runProcess('http-tcp', ['start:http']);
	await runProcess('worker', ['start:worker']);
	await runProcess('http-socket', ['start:http'], true);
	await oneShot('cli-ping', ['cli', 'ping']);
	await oneShot('unknown', ['unknown'], 64);
	console.log('PASS backend-next distribution smoke');
} catch (error) {
	for (const name of containers) {
		console.error(`--- ${name} ---\n${await docker('logs', '--tail', '30', name).catch(String)}`);
	}
	throw error;
} finally {
	for (const name of containers.reverse()) {
		await docker('rm', '--force', '--volumes', name).catch(error => console.error(error.message));
	}
	if (networkCreated) {
		await docker('network', 'rm', network).catch(error => console.error(error.message));
	}
	await rm(directory, { recursive: true, force: true });
}
