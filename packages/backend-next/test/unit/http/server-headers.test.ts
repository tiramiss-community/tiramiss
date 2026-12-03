/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Hono } from 'hono';
import { expect, test, vi } from 'vitest';
import corpus from '../../../../../docs/superpowers/compatibility/server-http/corpus.json' with { type: 'json' };
import observations from '../../../../../docs/superpowers/compatibility/server-http/observations.json' with { type: 'json' };
import { activityPubRedirect, serverHeaders } from '../../../src/http/server-headers.js';
import { closeHttp, listenHttp } from '../../../src/processes/http.js';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

for (const input of corpus.cases) {
	test(`matches pinned ServerService hooks over listening HTTP: ${input.id}`, async () => {
		const previous = process.env.NODE_ENV;
		process.env.NODE_ENV = input.mode;
		const app = new Hono().use('*', serverHeaders(input.config, async () => input.allow)).get('/test', c => {
			c.header('Cache-Control', 'public, max-age=180');
			if (input.location !== null) {
				c.header('Location', input.location);
			}
			c.header('Content-Type', 'text/plain; charset=utf-8');
			return c.body(input.body, input.status as ContentfulStatusCode);
		});
		const server = await listenHttp(app, { port: 0 });
		try {
			const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/test`, { headers: { accept: input.accept }, redirect: 'manual' });
			expect({ id: input.id, status: response.status, headers: Object.fromEntries(['strict-transport-security', 'location', 'link', 'content-type', 'cache-control'].map(key => [key, response.headers.get(key)])), body: await response.text() }).toEqual(observations.cases.find(item => item.id === input.id));
		} finally {
			await closeHttp(server);
			if (previous === undefined) {
				delete process.env.NODE_ENV;
			} else {
				process.env.NODE_ENV = previous;
			}
		}
	});
}

test('ordinary and local responses do not read redirect Meta', async () => {
	const read = vi.fn(async () => false);
	const app = new Hono().use('*', serverHeaders({ url: 'https://example.test' }, read))
		.get('/ordinary', c => c.text('ok'))
		.get('/local', c => c.redirect('https://example.test/next'))
		.get('/external', c => c.redirect('https://remote.test/next'));
	for (const path of ['/ordinary', '/local']) {
		await app.request(path, { headers: { Accept: 'application/activity+json' } });
	}
	await app.request('/external', { headers: { Accept: 'text/html' } });
	expect(read).not.toHaveBeenCalled();
});

test.each([true, false])('a standalone AP adapter under the global filter reads redirect permission once (allow=%s)', async allow => {
	const read = vi.fn(async () => allow);
	const app = new Hono().use('*', serverHeaders({ url: 'https://example.test' }, read))
		.get('/alias', c => activityPubRedirect(c, 'https://remote.test/actor', 301, { selfUrl: 'https://example.test', production: true, allowExternalApRedirect: read }));
	const response = await app.request('/alias', { headers: { Accept: 'application/activity+json' } });
	expect(response.status).toBe(allow ? 301 : 406);
	expect(read).toHaveBeenCalledTimes(1);
});

test.each([200, 302, 503])('HSTS reaches finalized raw Response routes with status %s', async status => {
	const app = new Hono().use('*', serverHeaders({ url: 'https://example.test' }, async () => true))
		.get('/raw', () => new Response('raw', { status, headers: status === 302 ? { Location: 'https://remote.test/next' } : {} }));
	const response = await app.request('/raw');
	expect(response.status).toBe(status);
	expect(response.headers.get('strict-transport-security')).toBe('max-age=15552000; preload');
});

test('HSTS reaches a raw error-handler response', async () => {
	const app = new Hono().use('*', serverHeaders({ url: 'https://example.test' }, async () => true))
		.get('/failed', () => {
			throw new Error('failed');
		});
	app.onError(() => new Response('failed', { status: 500 }));
	const response = await app.request('/failed');
	expect(response.status).toBe(500);
	expect(response.headers.get('strict-transport-security')).toBe('max-age=15552000; preload');
});

test('cloning an evaluated AP response to add headers does not read permission twice', async () => {
	const read = vi.fn(async () => true);
	const app = new Hono().use('*', serverHeaders({ url: 'https://example.test' }, read))
		.use('*', async (c, next) => {
			await next();
			c.res = new Response(c.res.body, { status: c.res.status, headers: c.res.headers });
			c.header('X-Extra', 'kept');
		})
		.get('/alias', c => activityPubRedirect(c, 'https://remote.test/actor', 301, { selfUrl: 'https://example.test', production: true, allowExternalApRedirect: read }));
	const response = await app.request('/alias', { headers: { Accept: 'application/activity+json' } });
	expect(response.status).toBe(301);
	expect(response.headers.get('X-Extra')).toBe('kept');
	expect(read).toHaveBeenCalledTimes(1);
});

test('permission lookup failure clears raw redirect headers before the listening HTTP error response', async () => {
	const app = new Hono().use('*', serverHeaders({ url: 'https://example.test' }, async () => {
		throw new Error('lookup failed');
	})).get('/raw', () => new Response(null, { status: 302, headers: { Location: 'https://remote.test/next', 'Content-Length': '0', 'Content-Type': 'application/octet-stream' } }));
	app.onError(() => new Response('lookup failed', { status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }));
	const server = await listenHttp(app, { port: 0 });
	try {
		const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/raw`, { headers: { Accept: 'application/activity+json' }, redirect: 'manual' });
		expect(response.status).toBe(500);
		expect(response.headers.get('Location')).toBeNull();
		expect(response.headers.get('Content-Length')).not.toBe('0');
		expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
		expect(response.headers.get('strict-transport-security')).toBe('max-age=15552000; preload');
		expect(await response.text()).toBe('lookup failed');
	} finally {
		await closeHttp(server);
	}
});

test('standalone redirect permission callbacks retain their receiver', async () => {
	const parts = { selfUrl: 'https://example.test', production: true, allowed: true, async allowExternalApRedirect() {
		return this.allowed;
	} };
	const app = new Hono().get('/alias', c => activityPubRedirect(c, 'https://remote.test/actor', 301, parts));
	expect((await app.request('/alias', { headers: { Accept: 'application/activity+json' } })).status).toBe(301);
});

test('changing the redirect target after evaluation requires a new policy decision', async () => {
	const read = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
	const app = new Hono().use('*', serverHeaders({ url: 'https://example.test' }, read))
		.use('*', async (c, next) => {
			await next();
			c.header('Location', 'https://other.test/next');
		})
		.get('/alias', c => activityPubRedirect(c, 'https://remote.test/actor', 301, { selfUrl: 'https://example.test', production: true, allowExternalApRedirect: read }));
	const response = await app.request('/alias', { headers: { Accept: 'application/activity+json' } });
	expect(response.status).toBe(406);
	expect(response.headers.get('Link')).toBe('<https://other.test/next>; rel="canonical"');
	expect(read).toHaveBeenCalledTimes(2);
});

test.each(['denied', 'failure', 'allowed'] as const)('a raw streaming redirect is released or delivered for policy %s', async policy => {
	let cancellations = 0;
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			controller.enqueue(new TextEncoder().encode('streamed redirect'));
			controller.close();
		},
		cancel() {
			cancellations++;
		},
	}, { highWaterMark: 0 });
	const app = new Hono().use('*', serverHeaders({ url: 'https://example.test' }, async () => {
		if (policy === 'failure') {
			throw new Error('lookup failed');
		}
		return policy === 'allowed';
	})).get('/stream', () => new Response(body, { status: 302, headers: { Location: 'https://remote.test/next' } }));
	app.onError(error => new Response(error.message, { status: 500 }));
	const server = await listenHttp(app, { port: 0 });
	try {
		const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/stream`, { headers: { Accept: 'application/activity+json' }, redirect: 'manual' });
		expect(response.status).toBe(policy === 'allowed' ? 302 : policy === 'denied' ? 406 : 500);
		expect(cancellations).toBe(policy === 'allowed' ? 0 : 1);
		expect(response.headers.get('strict-transport-security')).toBe('max-age=15552000; preload');
		if (policy === 'allowed') {
			expect(await response.text()).toBe('streamed redirect');
		} else {
			expect(response.headers.get('Location')).toBeNull();
			if (policy === 'failure') {
				expect(await response.text()).toBe('lookup failed');
			}
		}
	} finally {
		await closeHttp(server);
	}
});

test('a rejected stream cancellation does not replace the AP denial', async () => {
	const stream = new ReadableStream({ cancel() {
		throw new Error('cleanup failed');
	} }, { highWaterMark: 0 });
	const app = new Hono().use('*', serverHeaders({ url: 'https://example.test' }, async () => false))
		.get('/stream', () => new Response(stream, { status: 302, headers: { Location: 'https://remote.test/next' } }));
	const response = await app.request('/stream', { headers: { Accept: 'application/activity+json' } });
	expect(response.status).toBe(406);
	expect(await response.text()).toContain('Refusing to relay remote ActivityPub object lookup.');
});

test('a pending cancellation does not prevent the HTTP policy response', async () => {
	const stream = new ReadableStream({ cancel: () => new Promise<void>(() => {}) }, { highWaterMark: 0 });
	const app = new Hono().use('*', serverHeaders({ url: 'https://example.test' }, async () => false))
		.get('/stream', () => new Response(stream, { status: 302, headers: { Location: 'https://remote.test/next' } }));
	expect((await app.request('/stream', { headers: { Accept: 'application/activity+json' } })).status).toBe(406);
});
