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
