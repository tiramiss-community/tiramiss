/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, lstat, readFile, writeFile, symlink, mkdir } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { expect, test } from 'vitest';
import { closeHttp, listenHttp } from '../../src/processes/http.js';

async function response(socket: string): Promise<string> {
	return new Promise((resolve, reject) => {
		request({ socketPath: socket, path: '/', agent: false }, res => {
			let body = '';
			res.setEncoding('utf8');
			res.on('data', chunk => {
				body += chunk; 
			});
			res.on('end', () => resolve(body));
		}).on('error', reject).end();
	});
}

const app = (body = 'replacement') => new Hono().get('/', c => c.text(body));

test.each(['file', 'stale socket', 'symlink'])('replaces an existing %s before accepting HTTP and applying chmod', async kind => {
	const directory = await mkdtemp(join(tmpdir(), 'socket-replacement-'));
	const socket = join(directory, 'http.sock');
	const target = join(directory, 'target');
	let server: Awaited<ReturnType<typeof listenHttp>> | undefined;
	try {
		if (kind === 'file') {
			await writeFile(socket, 'old file');
		} else if (kind === 'stale socket') {
			execFileSync(process.execPath, ['-e', 'require(\'node:net\').createServer().listen(process.argv[1], () => process.exit(0))', socket]);
		} else {
			await writeFile(target, 'preserve target');
			await symlink(target, socket);
		}
		server = await listenHttp(app(), { socket, chmodSocket: '640' });
		expect((await lstat(socket)).isSocket()).toBe(true);
		expect((await lstat(socket)).mode & 0o777).toBe(0o640);
		expect(await response(socket)).toBe('replacement');
		if (kind === 'symlink') {
			expect(await readFile(target, 'utf8')).toBe('preserve target');
		}
		await closeHttp(server);
		server = undefined;
		await expect(lstat(socket)).rejects.toMatchObject({ code: 'ENOENT' });
	} finally {
		if (server) {
			await closeHttp(server);
		}
		await rm(directory, { recursive: true, force: true });
	}
});

test('replaces a live listener; closing its old owner removes the replacement pathname', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'socket-takeover-'));
	const socket = join(directory, 'http.sock');
	let first: Awaited<ReturnType<typeof listenHttp>> | undefined;
	let second: Awaited<ReturnType<typeof listenHttp>> | undefined;
	try {
		first = await listenHttp(app('first'), { socket });
		expect(await response(socket)).toBe('first');
		second = await listenHttp(app('second'), { socket });
		expect(first.listening).toBe(true);
		expect(await response(socket)).toBe('second');
		await closeHttp(first);
		first = undefined;
		expect(second.listening).toBe(true);
		await expect(response(socket)).rejects.toMatchObject({ code: 'ENOENT' });
	} finally {
		if (first) {
			await closeHttp(first);
		}
		if (second) {
			await closeHttp(second);
		}
		await rm(directory, { recursive: true, force: true });
	}
});

test.each(['directory', 'dangling symlink'])('propagates an existing %s failure without deleting it', async kind => {
	const directory = await mkdtemp(join(tmpdir(), 'socket-unlink-failure-'));
	const socket = join(directory, 'http.sock');
	try {
		if (kind === 'directory') {
			await mkdir(socket);
		} else {
			await symlink(join(directory, 'missing'), socket);
		}
		await expect(listenHttp(app(), { socket })).rejects.toMatchObject({ code: kind === 'directory' ? 'EISDIR' : 'EADDRINUSE' });
		expect(kind === 'directory' ? (await lstat(socket)).isDirectory() : (await lstat(socket)).isSymbolicLink()).toBe(true);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
