/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { expect, test } from 'vitest';
import { closeHttp, listenHttp } from '../../src/processes/http.js';

test('existing TCP listener propagates an occupied port failure without stopping the first listener', async () => {
	const app = new Hono().get('/', c => c.text('ready'));
	const first = await listenHttp(app, { port: 0 });
	try {
		const port = (first.address() as { port: number }).port;
		await expect(listenHttp(app, { port })).rejects.toMatchObject({ code: 'EADDRINUSE' });
		expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('ready');
	} finally {
		await closeHttp(first);
	}
});

test('existing Unix listener serves HTTP, applies socket permissions and propagates missing-parent failure', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'http-listen-563-'));
	const socket = join(dir, 'http.sock');
	const app = new Hono().get('/', c => c.text('socket-ready'));
	const server = await listenHttp(app, { socket, chmodSocket: '660' });
	try {
		expect((await stat(socket)).mode & 0o777).toBe(0o660);
		const response = await new Promise<string>((resolve, reject) => {
			request({ socketPath: socket, path: '/' }, res => {
				let body = '';
				res.setEncoding('utf8');
				res.on('data', chunk => {
					body += chunk;
				});
				res.on('end', () => resolve(body));
			}).on('error', reject).end();
		});
		expect(response).toBe('socket-ready');
		await expect(listenHttp(app, { socket: join(dir, 'absent', 'http.sock') })).rejects.toMatchObject({ code: 'EACCES' });
	} finally {
		await closeHttp(server);
		await rm(dir, { recursive: true, force: true });
	}
});
