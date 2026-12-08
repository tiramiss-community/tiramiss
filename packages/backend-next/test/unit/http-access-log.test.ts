/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import cluster from 'node:cluster';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { connect } from 'node:net';
import { setImmediate } from 'node:timers/promises';
import { Hono } from 'hono';
import { expect, test } from 'vitest';
import { parseLoggingConfig } from '../../src/config/logging.js';
import { createHttpAccessLog } from '../../src/http/access-log.js';
import { apiErrorResponse } from '../../src/http/api-error.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import type { Server } from 'node:http';

const observations: { responseCases: { id: string; records: Record<string, unknown>[] }[] } = JSON.parse(
	readFileSync(new URL('../../../../docs/superpowers/compatibility/http-access-log/observations.json', import.meta.url), 'utf8'),
);
const allStatuses = ['2xx', '3xx', '4xx', '5xx'];
const development = { NODE_ENV: 'development' };

function setup(input: unknown, environment: NodeJS.ProcessEnv = development) {
	const lines: string[] = [];
	const configuration = parseLoggingConfig(input);
	const logger = createLogger('http', line => lines.push(line), configuration, environment);
	const accessLog = createHttpAccessLog(configuration, logger, environment.NODE_ENV);
	const app = new Hono();
	if (accessLog) {
		app.use('*', accessLog.middleware);
	}
	return { app, accessLog, configuration, lines, logger };
}

function url(server: Server, path: string) {
	return `http://127.0.0.1:${(server.address() as { port: number }).port}${path}`;
}

function gate() {
	let resolve!: () => void;
	const ready = new Promise<void>(done => {
		resolve = done;
	});
	return { ready, resolve };
}

function expectSourceRecord(id: string, line: string, response: Response) {
	const [record] = observations.responseCases.find(item => item.id === id)!.records;
	const actual = JSON.parse(line);
	const length = response.headers.get('content-length');
	expect(actual).toEqual({
		...record,
		timestamp: expect.any(String),
		durationMs: expect.any(Number),
		processId: process.pid,
		isPrimary: cluster.isPrimary,
		workerId: cluster.isPrimary ? null : (cluster.worker?.id ?? null),
	});
	expect(new Date(actual.timestamp).toISOString()).toBe(actual.timestamp);
	expect(actual.durationMs).toBeGreaterThanOrEqual(0);
	expect(actual.responseSizeBytes).toBe(length === null ? null : Number(length));
}

test('records completed 2xx, redirects, unknown routes, API 4xx and thrown 5xx with metadata only', async () => {
	class AccessTestError extends Error {
		override name = 'AccessTestError';
	}

	const { app, accessLog, lines, logger } = setup({
		format: 'json', level: 'off', domains: { http: 'off' }, access: { statusClasses: allStatuses, bodies: { request: true, response: true } },
	});
	app.get('/items/:id', c => c.text('ok'));
	app.get('/redirect', c => c.body('', 302, { Location: '/private-location', 'Content-Length': '0' }));
	app.post('/api/items/:id', async c => {
		await c.req.json();
		return apiErrorResponse({ message: 'private-api-response', code: 'INVALID_PARAM', id: 'bad-input' });
	});
	app.get('/failure', () => {
		throw new AccessTestError('private-stack-message');
	});
	app.onError((_error, c) => c.text('failed', 500));
	app.notFound(c => c.body(null, 404));
	const server = await listenHttp(app, { port: 0 }, accessLog);
	try {
		logger.error('filtered-by-normal-level');
		for (const [id, path] of [
			['ok', '/items/private-id?private-query=1'],
			['redirect', '/redirect'],
			['not-found', '/private-missing-path'],
			['error', '/failure'],
		]) {
			const response = await fetch(url(server, path), { redirect: 'manual', headers: { Authorization: 'private-header' } });
			await response.text();
			expectSourceRecord(id, lines.at(-1)!, response);
		}

		const api = await fetch(url(server, '/api/items/private-id?private-query=2'), {
			method: 'POST',
			body: JSON.stringify({ i: 'private-request-body' }),
			headers: { 'Content-Type': 'application/json' },
		});
		expect(await api.json()).toMatchObject({ error: { code: 'INVALID_PARAM' } });
		expect(lines).toHaveLength(5);
		const record = JSON.parse(lines[4]);
		const length = api.headers.get('content-length');
		expect(record).toMatchObject({ type: 'access', method: 'POST', route: '/api/items/:id', statusCode: 400 });
		expect(record.responseSizeBytes).toBe(length === null ? null : Number(length));
		expect(record).not.toHaveProperty('errorType');
		expect(lines.join('\n')).not.toMatch(/private-|requestBody|responseBody|filtered-by-normal-level/);
	} finally {
		await closeHttp(server);
	}
});

test.each([
	{ id: 'disabled by default', configuration: {}, environment: development, count: 0 },
	{ id: 'filtered by status', configuration: { access: { statusClasses: ['4xx'] } }, environment: development, count: 1 },
	{ id: 'quiet', configuration: { access: { statusClasses: allStatuses, bodies: { request: true } } }, environment: { ...development, MK_QUIET: '1' }, count: 0 },
])('uses the logger sink only for selected responses ($id)', async ({ configuration, environment, count }) => {
	const { app, accessLog, lines } = setup(configuration, environment);
	app.get('/okay', c => c.text('ok'));
	app.get('/bad/:id', c => c.text('bad input', 400));
	const server = await listenHttp(app, { port: 0 }, accessLog);
	try {
		await (await fetch(url(server, '/okay'))).text();
		expect(lines).toEqual([]);
		await (await fetch(url(server, '/bad/private-id'))).text();
		expect(lines).toHaveLength(count);
		if (count) {
			expect(JSON.parse(lines[0])).toMatchObject({ type: 'access', route: '/bad/:id', statusCode: 400 });
		}
	} finally {
		await closeHttp(server);
	}
});

test('uses the configured pretty format and time prefix on the same sink after configure', async () => {
	const { app, accessLog, configuration, lines, logger } = setup(
		{ access: { statusClasses: ['5xx'] } },
		{ ...development, MK_WITH_LOG_TIME: '1' },
	);
	app.get('/bad/:id', c => c.text('bad', 500));
	const server = await listenHttp(app, { port: 0 }, accessLog);
	try {
		logger.configure({ ...configuration, format: 'pretty', level: 'error', domains: { http: 'off' } });
		await (await fetch(url(server, '/bad/private-id'))).text();
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatch(/^\d{2}:\d{2}:\d{2} ERR {2}\*\t\[access\]\tGET \/bad\/:id 500 \d+\.\d{2}ms 3B$/);
	} finally {
		await closeHttp(server);
	}
});

test('warns once in production and still emits selected access metadata', async () => {
	const { app, accessLog, lines } = setup({
		access: { statusClasses: ['2xx'], bodies: { request: true, response: true } },
	}, { NODE_ENV: 'production' });
	app.get('/ok', c => c.text('private-response'));
	const server = await listenHttp(app, { port: 0 }, accessLog);
	try {
		await (await fetch(url(server, '/ok'))).text();
		expect(lines.map(line => JSON.parse(line))).toMatchObject([
			{ level: 'warn', event: 'logging.access.bodies is disabled in production mode' },
			{ type: 'access', route: '/ok', statusCode: 200 },
		]);
		expect(lines.join('\n')).not.toMatch(/private-response|requestBody|responseBody/);
	} finally {
		await closeHttp(server);
	}
});

test('delivers the first chunk of a live stream before completion and emits access only on finish', async () => {
	const release = gate();
	const { app, accessLog, lines } = setup({ access: { statusClasses: ['2xx'], bodies: { response: true } } });
	app.get('/stream', () => new Response(new ReadableStream<Uint8Array>({
		async start(controller) {
			controller.enqueue(Buffer.from('first'));
			await release.ready;
			controller.enqueue(Buffer.from('last'));
			controller.close();
		},
	}), { headers: { 'Content-Type': 'text/plain' } }));
	const server = await listenHttp(app, { port: 0 }, accessLog);
	try {
		expect(JSON.parse(lines[0])).toMatchObject({ level: 'warn', event: 'logging.access.bodies is unavailable in backend-next' });
		const response = await fetch(url(server, '/stream'), { signal: AbortSignal.timeout(4000) });
		const reader = response.body!.getReader();
		const first = await reader.read();
		expect(first.done).toBe(false);
		expect(Buffer.from(first.value!).toString()).toBe('first');
		expect(lines).toHaveLength(1);
		release.resolve();
		const last = await reader.read();
		expect(Buffer.from(last.value!).toString()).toBe('last');
		expect((await reader.read()).done).toBe(true);
		expect(lines).toHaveLength(2);
		expectSourceRecord('stream', lines[1], response);
	} finally {
		release.resolve();
		await closeHttp(server);
	}
});

test('drains an accepted handler after its client disconnects without an access record', async () => {
	const started = gate();
	const release = gate();
	const disconnected = gate();
	const { app, accessLog, lines } = setup({ access: { statusClasses: allStatuses } });
	let completed = false;
	app.get('/wait', async c => {
		started.resolve();
		await release.ready;
		completed = true;
		return c.text('finished');
	});
	const server = await listenHttp(app, { port: 0 }, accessLog);
	server.once('request', (_request, response) => response.once('close', disconnected.resolve));
	const client = request(url(server, '/wait')).on('error', () => {});
	client.end();
	let stopping: Promise<void> | undefined;
	try {
		await started.ready;
		client.destroy();
		await disconnected.ready;
		let closed = false;
		stopping = closeHttp(server).then(() => {
			closed = true;
		});
		await setImmediate();
		expect(closed).toBe(false);
		expect(completed).toBe(false);
		release.resolve();
		await stopping;
		expect(completed).toBe(true);
		expect(lines).toEqual([]);
	} finally {
		release.resolve();
		client.destroy();
		await (stopping ?? closeHttp(server));
	}
});

test('records wire Content-Length for finite, explicit, HEAD and chunked responses', async () => {
	const { app, accessLog, lines } = setup({ access: { statusClasses: ['2xx'] } });
	app.get('/automatic', c => c.text('abc'));
	app.get('/explicit', c => c.text('abc', 200, { 'Content-Length': '3' }));
	app.get('/chunked', () => new Response(new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(Buffer.from('abc'));
			controller.close();
		},
	}), { headers: { 'Transfer-Encoding': 'chunked' } }));
	app.get('/explicit-stream', () => new Response(new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(Buffer.from('abc'));
			controller.close();
		},
	}), { headers: { 'Content-Length': '3' } }));
	const server = await listenHttp(app, { port: 0 }, accessLog);
	try {
		for (const [path, method, expectedLength, expectedBytes] of [
			['/automatic', 'GET', 3, 3],
			['/explicit', 'GET', 3, 3],
			['/explicit', 'HEAD', 3, 0],
			['/chunked', 'GET', null, 3],
			['/explicit-stream', 'GET', 3, 3],
		] as const) {
			const response = await fetch(url(server, path), { method });
			expect(response.status).toBe(200);
			expect((await response.arrayBuffer()).byteLength).toBe(expectedBytes);
			expect(response.headers.get('content-length')).toBe(expectedLength === null ? null : String(expectedLength));
			expect(JSON.parse(lines.at(-1)!)).toMatchObject({ method, route: path, responseSizeBytes: expectedLength });
		}
		expect(lines).toHaveLength(5);
	} finally {
		await closeHttp(server);
	}
});

test('a failed access sink preserves HTTP completion and shutdown', async () => {
	const configuration = parseLoggingConfig({ access: { statusClasses: ['2xx'] } });
	let attempts = 0;
	const logger = createLogger('http', () => {
		attempts++;
		throw new Error('sink unavailable');
	}, configuration, development);
	const accessLog = createHttpAccessLog(configuration, logger)!;
	const app = new Hono().use('*', accessLog.middleware).get('/ok', c => c.text('ok'));
	const server = await listenHttp(app, { port: 0 }, accessLog);
	const laterFinish = gate();
	server.once('request', (_incoming, response) => response.once('finish', laterFinish.resolve));
	try {
		expect(await (await fetch(url(server, '/ok'))).text()).toBe('ok');
		await laterFinish.ready;
		expect(attempts).toBe(1);
	} finally {
		await closeHttp(server);
	}
});

test('records a completed refusal while draining with its empty response length', async () => {
	const { app, accessLog, lines } = setup({ access: { statusClasses: ['5xx'] } });
	const entered = gate();
	const release = gate();
	const refused = gate();
	app.get('/slow', async c => {
		entered.resolve();
		await release.ready;
		return c.text('completed');
	});
	const server = await listenHttp(app, { port: 0 }, accessLog);
	server.on('request', incoming => {
		if (incoming.url === '/healthz') {
			refused.resolve();
		}
	});
	const socket = connect((server.address() as { port: number }).port, '127.0.0.1');
	let output = '';
	socket.on('data', chunk => {
		output += chunk.toString();
	});
	const ended = new Promise<void>((resolve, reject) => {
		socket.on('end', resolve);
		socket.on('error', reject);
	});
	let stopping: Promise<void> | undefined;
	try {
		socket.write('GET /slow HTTP/1.1\r\nHost: localhost\r\n\r\n');
		await entered.ready;
		stopping = closeHttp(server);
		socket.write('GET /healthz HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
		await refused.ready;
		release.resolve();
		await Promise.all([stopping, ended]);
		expect(output).toContain('HTTP/1.1 503');
		expect(lines).toHaveLength(1);
		expect(JSON.parse(lines[0])).toMatchObject({ method: 'GET', route: null, statusCode: 503, responseSizeBytes: 0 });
	} finally {
		release.resolve();
		socket.destroy();
		await (stopping ?? closeHttp(server));
	}
});

test('unmatched API middleware logs null while matched wildcard handlers retain their route and 404 bytes', async () => {
	const { app, accessLog, lines } = setup({ access: { statusClasses: allStatuses } });

	function routes(target: Hono) {
		target.use('/api/*', async (c, next) => {
			c.header('X-Middleware', 'preserved');
			await next();
		});
		target.post('/api/items/:id', c => c.text('ok'));
		target.all('/wild/*', c => c.req.path.endsWith('/missing') ? c.notFound() : c.text('ok'));
	}

	routes(app);
	app.all('*', accessLog!.fallback);
	const baseline = new Hono();
	routes(baseline);
	const ordinary = await listenHttp(baseline, { port: 0 });
	const observed = await listenHttp(app, { port: 0 }, accessLog);
	try {
		for (const [path, method, route, status] of [
			['/api/none', 'GET', null, 404],
			['/api/items/private', 'GET', null, 404],
			['/api/items/private', 'POST', '/api/items/:id', 200],
			['/wild/private', 'GET', '/wild/*', 200],
			['/wild/missing', 'GET', '/wild/*', 404],
		] as const) {
			const normal = await fetch(url(ordinary, path), { method });
			const logged = await fetch(url(observed, path), { method });
			expect(logged.status).toBe(status);
			expect(logged.status).toBe(normal.status);
			for (const header of ['content-type', 'content-length', 'x-middleware']) {
				expect(logged.headers.get(header)).toBe(normal.headers.get(header));
			}
			expect(Buffer.from(await logged.arrayBuffer())).toEqual(Buffer.from(await normal.arrayBuffer()));
			expect(JSON.parse(lines.at(-1)!)).toMatchObject({ method, route, statusCode: status });
		}
		expect(lines).toHaveLength(5);
		expect(lines.join('\n')).not.toContain('private');
	} finally {
		await Promise.all([closeHttp(ordinary), closeHttp(observed)]);
	}
});
