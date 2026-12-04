/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { appendFile, lstat } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createTestDatabase } from '../helpers/database.js';
import { configuration, launch } from '../helpers/process.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';

const source = JSON.parse(readFileSync(new URL('../../../../docs/superpowers/compatibility/runtime-lifecycle/socket/source-observations.json', import.meta.url), 'utf8')) as { cases: { name: string; ready: boolean; mode?: number; error?: string }[] };
const observation = (name: string) => source.cases.find(row => row.name === name)!;

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
});
afterAll(async () => {
	await database?.close();
});

async function socketStatus(socket: string): Promise<number | undefined> {
	return new Promise((resolve, reject) => {
		const req = request({ socketPath: socket, path: '/api/not-implemented' }, response => {
			response.resume();
			resolve(response.statusCode);
		});
		req.on('error', reject);
		req.end();
	});
}

function records(child: ReturnType<typeof launch>): Record<string, unknown>[] {
	return child.output().trim().split('\n').flatMap(line => {
		try {
			return [JSON.parse(line) as Record<string, unknown>];
		} catch {
			return [];
		}
	});
}

function spawn(role: string, path: string) {
	const child = launch(`built/entrypoints/${role}.js`, path, { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${new URL('../fixtures/observe-forks.mjs', import.meta.url).href}` });
	const closed = new Promise<void>(resolve => child.child.once('close', () => resolve()));
	return { ...child, closed };
}

function assertNoChildren(child: ReturnType<typeof launch>) {
	const stopped = records(child).find(record => record.event === 'supervisor.stopped');
	expect(stopped, child.output()).toMatchObject({ failed: true });
	const forks = child.messages.filter((message): message is { type: string; pid: number } => Boolean(message && typeof message === 'object' && 'type' in message && message.type === 'observed-fork'));
	const pids = new Set(forks.map(message => message.pid));
	expect(pids.size, child.output()).toBe(2);
	for (const pid of pids) {
		expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
	}
}

test.each(['http', 'supervisor'])('normal %s applies octal socket mode before ready and removes socket after SIGINT', async role => {
	const owner = await configuration(database.config);
	const socket = join(owner.directory, 'http.sock');
	const config = await configuration({ ...database.config, http: { socket } });
	await appendFile(config.path, 'chmodSocket: \'640\'\n');
	const child = spawn(role, config.path);
	try {
		await child.ready;
		expect((await lstat(socket)).mode & 0o777).toBe(observation('mode').mode);
		expect(await socketStatus(socket)).toBe(404);
		child.child.kill('SIGINT');
		await child.closed;
		expect((await child.exit).code, child.output()).toBe(0);
		await expect(lstat(socket)).rejects.toMatchObject({ code: 'ENOENT' });
	} finally {
		await child.close();
		await child.closed;
		await config.close();
		await owner.close();
	}
});

test.each(['http', 'supervisor'])('normal %s rejects malformed chmodSocket before ready and releases the socket', async role => {
	const owner = await configuration(database.config);
	const socket = join(owner.directory, 'http.sock');
	const config = await configuration({ ...database.config, http: { socket } });
	await appendFile(config.path, 'chmodSocket: \'640invalid\'\n');
	const child = spawn(role, config.path);
	try {
		await expect(child.ready).rejects.toThrow('Exited before ready');
		await child.closed;
		expect((await child.exit).code, child.output()).toBe(1);
		expect(child.messages.filter((message: any) => message.type === 'ready')).toEqual([]);
		expect(child.output()).toContain(observation('malformed-mode').error);
		await expect(lstat(socket)).rejects.toMatchObject({ code: 'ENOENT' });
		if (role === 'supervisor') {
			assertNoChildren(child);
		}
	} finally {
		await child.close();
		await child.closed;
		await config.close();
		await owner.close();
	}
});

test.each(['http', 'supervisor'])('normal %s fails before ready when the Unix socket parent is missing', async role => {
	const owner = await configuration(database.config);
	const socket = join(owner.directory, 'missing', 'http.sock');
	const config = await configuration({ ...database.config, http: { socket } });
	const child = spawn(role, config.path);
	try {
		await expect(child.ready).rejects.toThrow('Exited before ready');
		await child.closed;
		expect((await child.exit).code, child.output()).toBe(1);
		expect(child.messages.filter((message: any) => message.type === 'ready')).toEqual([]);
		expect(child.output()).toContain(observation('missing-parent').error);
		if (role === 'supervisor') {
			assertNoChildren(child);
		}
	} finally {
		await child.close();
		await child.closed;
		await config.close();
		await owner.close();
	}
});

test.each(['http', 'supervisor'])('normal %s fails before ready when the TCP port is occupied', async role => {
	const reservation = createServer();
	await new Promise<void>(resolve => reservation.listen(0, '0.0.0.0', resolve));
	const port = (reservation.address() as { port: number }).port;
	const config = await configuration({ ...database.config, http: { port } });
	const child = spawn(role, config.path);
	try {
		await expect(child.ready).rejects.toThrow('Exited before ready');
		await child.closed;
		expect((await child.exit).code, child.output()).toBe(1);
		expect(child.messages.filter((message: any) => message.type === 'ready')).toEqual([]);
		expect(child.output()).toContain(observation('occupied-tcp').error);
		if (role === 'supervisor') {
			assertNoChildren(child);
		}
	} finally {
		await child.close();
		await child.closed;
		await config.close();
		await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
	}
});
