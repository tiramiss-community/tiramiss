/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { appendFile, lstat, mkdir, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createTestDatabase } from '../helpers/database.js';
import { configuration, launch } from '../helpers/process.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';

const source = JSON.parse(readFileSync(new URL('../../../../docs/superpowers/compatibility/runtime-lifecycle/socket-replacement/source-observations.json', import.meta.url), 'utf8')) as { cases: { name: string; ready: boolean; error?: string }[] };
let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
});
afterAll(async () => {
	await database?.close(); 
});

async function status(socket: string): Promise<number | undefined> {
	return new Promise((resolve, reject) => {
		request({ socketPath: socket, path: '/api/not-implemented', agent: false }, res => {
			res.resume();
			res.on('end', () => resolve(res.statusCode));
		}).on('error', reject).end();
	});
}

function spawn(role: string, path: string) {
	const child = launch(`built/entrypoints/${role}.js`, path, { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${new URL('../fixtures/observe-forks.mjs', import.meta.url).href}` });
	const closed = new Promise<void>(resolve => child.child.once('close', () => resolve()));
	return { ...child, closed };
}

for (const role of ['http', 'supervisor']) {
	test.each(['file', 'stale socket'])(`normal ${role} replaces an existing %s and removes its socket on SIGTERM`, async kind => {
		const config = await configuration({ ...database.config, http: {} });
		const socket = join(config.directory, 'http.sock');
		if (kind === 'file') {
			await writeFile(socket, 'old file');
		} else {
			execFileSync(process.execPath, ['-e', 'require(\'node:net\').createServer().listen(process.argv[1], () => process.exit(0))', socket]);
		}
		await appendFile(config.path, `socket: ${socket}\nchmodSocket: '640'\n`);
		const child = spawn(role, config.path);
		try {
			await child.ready;
			expect(source.cases.find(row => row.name === kind)?.ready).toBe(true);
			expect((await lstat(socket)).isSocket()).toBe(true);
			expect((await lstat(socket)).mode & 0o777).toBe(0o640);
			expect(await status(socket)).toBe(404);
			child.child.kill('SIGTERM');
			await child.closed;
			expect((await child.exit).code, child.output()).toBe(0);
			await expect(lstat(socket)).rejects.toMatchObject({ code: 'ENOENT' });
		} finally {
			await child.close();
			await child.closed;
			await config.close();
		}
	});

	test(`normal ${role} reports unlink failure before ready and stops all children`, async () => {
		const config = await configuration({ ...database.config, http: {} });
		const socket = join(config.directory, 'http.sock');
		await mkdir(socket);
		await appendFile(config.path, `socket: ${socket}\n`);
		const child = spawn(role, config.path);
		try {
			await expect(child.ready).rejects.toThrow('Exited before ready');
			await child.closed;
			expect((await child.exit).code, child.output()).toBe(1);
			expect(child.output()).toContain(source.cases.find(row => row.name === 'directory')!.error);
			expect(child.messages.filter((message: any) => message.type === 'ready')).toEqual([]);
			expect((await lstat(socket)).isDirectory()).toBe(true);
			if (role === 'supervisor') {
				const forks = child.messages.filter((message: any) => message.type === 'observed-fork') as { pid: number }[];
				expect(new Set(forks.map(message => message.pid)).size).toBe(2);
				for (const { pid } of forks) {
					expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
				}
				expect(child.output()).toContain('supervisor.stopped');
			}
		} finally {
			await child.close();
			await child.closed;
			await config.close();
		}
	});

	test(`normal ${role} replaces a live HTTP socket and retains native old-owner shutdown semantics`, async () => {
		const config = await configuration({ ...database.config, http: {} });
		const socket = join(config.directory, 'http.sock');
		await appendFile(config.path, `socket: ${socket}\n`);
		const first = spawn('http', config.path);
		let second: ReturnType<typeof spawn> | undefined;
		try {
			await first.ready;
			const inode = (await lstat(socket)).ino;
			expect(await status(socket)).toBe(404);
			second = spawn(role, config.path);
			await second.ready;
			expect((await lstat(socket)).ino).not.toBe(inode);
			expect(first.child.exitCode).toBeNull();
			expect(await status(socket)).toBe(404);
			first.child.kill('SIGTERM');
			await first.closed;
			expect((await first.exit).code, first.output()).toBe(0);
			expect(second.child.exitCode).toBeNull();
			await expect(status(socket)).rejects.toMatchObject({ code: 'ENOENT' });
			second.child.kill('SIGTERM');
			await second.closed;
			expect((await second.exit).code, second.output()).toBe(0);
		} finally {
			await first.close();
			await first.closed;
			await second?.close();
			await second?.closed;
			await config.close();
		}
	});
}
