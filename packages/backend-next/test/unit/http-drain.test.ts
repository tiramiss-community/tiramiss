/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { request } from 'node:http';
import { Hono } from 'hono';
import { expect, test } from 'vitest';
import { listenHttp, closeHttp } from '../../src/processes/http.js';
test('waits for an accepted handler after its HTTP client has disconnected', async () => {
	let entered!: () => void;
	const started = new Promise<void>((resolve) => {
		entered = resolve;
	});
	let release!: () => void;
	const pending = new Promise<void>((resolve) => {
		release = resolve;
	});
	let completed = false;
	const app = new Hono();
	app.get('/', async (context) => {
		entered();
		await pending;
		completed = true;
		return context.text('done');
	});
	const server = await listenHttp(app, { port: 0 });
	const req = request({ hostname: '127.0.0.1', port: (server.address() as { port: number }).port });
	req.on('error', () => {});
	req.end();
	let closed = false;
	try {
		await started;
		req.destroy();
		const draining = closeHttp(server).then(() => {
			closed = true;
		});
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(completed).toBe(false);
		expect(closed).toBe(false);
		release();
		await draining;
		expect(completed).toBe(true);
	} finally {
		release();
		req.destroy();
		if (server.listening) {
			await closeHttp(server);
		}
	}
});

test.each(['/healthz', '/healthz/'])('draining rejects a pipelined %s with empty no-store 503', async path => {
	const { connect } = await import('node:net');
	let entered!: () => void;
	const started = new Promise<void>(resolve => {
		entered = resolve;
	});
	let release!: () => void;
	const pending = new Promise<void>(resolve => {
		release = resolve;
	});
	const app = new Hono().get('/slow', async c => {
		entered();
		await pending;
		return c.text('completed');
	});
	const server = await listenHttp(app, { port: 0 });
	const socket = connect((server.address() as { port: number }).port, '127.0.0.1');
	let output = '';
	socket.on('data', chunk => {
		output += chunk.toString();
	});
	const ended = new Promise<void>((resolve, reject) => {
		socket.on('end', resolve); socket.on('error', reject);
	});
	try {
		socket.write('GET /slow HTTP/1.1\r\nHost: localhost\r\n\r\n');
		await started;
		const refused = new Promise<void>(resolve => server.on('request', req => {
			if (req.url === path) {
				resolve();
			}
		}));
		const stopping = closeHttp(server);
		socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`);
		await refused;
		release();
		await Promise.all([stopping, ended]);
		const response = output.slice(output.indexOf('HTTP/1.1 503'));
		expect(response).toContain('HTTP/1.1 503');
		expect(response).toContain('Cache-Control: no-store');
		expect(response.split('\r\n\r\n')[1]).toBe('');
	} finally {
		release();
		socket.destroy();
		if (server.listening) {
			await closeHttp(server);
		}
	}
});
