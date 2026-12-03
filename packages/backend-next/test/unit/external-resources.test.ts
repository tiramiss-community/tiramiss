/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createHash } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { createAccessRequest } from '../../src/modules/access/public.js';
import { createExternalResources } from '../../src/modules/external-resources/public.js';
import { createExternalResourceEndpoints } from '../../src/http/external-resources-api.js';
import { createApiEndpoints } from '../../src/http/api-endpoint.js';
import corpus from '../../../../docs/superpowers/compatibility/external-resources/corpus.json' with { type: 'json' };
import observations from '../../../../docs/superpowers/compatibility/external-resources/observations.json' with { type: 'json' };
import type { OutboundResponse } from '../../src/application/outbound-http.js';

const rss = '<?xml version="1.0"?><rss version="2.0"><channel><title>Test feed</title><link>https://example.test/</link><description>Feed</description><item><title>Entry</title><guid>entry1</guid><description>Hello &amp; bye</description></item></channel></rss>';
const response = (text = rss, finalUrl = 'https://example.test/feed'): OutboundResponse => ({ status: 200, statusText: 'OK', finalUrl, header: () => null, text: async () => text, json: async () => JSON.parse(text) });
const guest = () => createAccessRequest({}, null);
const native = () => createAccessRequest({ requireCredential: true, secure: true }, { userId: 'user', native: true });

function setup() {
	const send = vi.fn(async () => response());
	const getJson = vi.fn(async (): Promise<unknown> => ({ type: 'text', data: 'a\r\nb' }));
	const limit = vi.fn(async () => {});
	const readActor = vi.fn(async () => ({ access: { isSuspended: false, isModerator: false, isAdministrator: false }, rateLimitFactor: 1 }));
	return { app: createExternalResources({ send, getJson, limit, readActor }), send, getJson, limit, readActor };
}

const hash = (data: string) => createHash('sha512').update(data).digest('hex');

test('returns original external data after hashing CRLF as LF', async () => {
	const { app, getJson } = setup();
	await expect(app.fetchResource(native(), { url: 'https://example.test/data', hash: hash('a\nb') })).resolves.toEqual({ type: 'text', data: 'a\r\nb' });
	expect(getJson).toHaveBeenCalledWith('https://example.test/data');
	await expect(app.fetchResource(native(), { url: 'https://example.test/data', hash: hash('a\r\nb') })).rejects.toMatchObject({ code: 'EXT_RESOURCE_HASH_DIDNT_MATCH' });
});

test.each([[], {}, { type: '', data: 'x' }, { type: 'text', data: '' }])('rejects malformed external JSON %j', async value => {
	const { app, getJson } = setup();
	getJson.mockResolvedValue(value);
	await expect(app.fetchResource(native(), { url: 'https://example.test/data', hash: hash('x') })).rejects.toMatchObject({ code: 'EXT_RESOURCE_RETURNED_INVALID_SCHEMA' });
});

test.each(['', 'invalid', 'file:///tmp/feed', 'https://user@example.test/feed', 'https://user:pass@example.test/feed', `https://example.test/${'x'.repeat(8192)}`])('rejects invalid RSS URL %s without occupying a slot', async url => {
	const { app, send } = setup();
	await expect(app.fetchRss(guest(), { url })).rejects.toMatchObject({ code: 'INVALID_URL' });
	expect(send).not.toHaveBeenCalled();
	await expect(app.fetchRss(guest(), { url: 'https://example.test/feed' })).resolves.toMatchObject({ title: 'Test feed', items: [{ title: 'Entry' }] });
});

test('normalizes fragment, host and default port and shares only concurrent execution', async () => {
	const { app, send } = setup();
	const first = app.fetchRss(guest(), { url: 'https://EXAMPLE.test:443/feed#one' });
	const second = app.fetchRss(guest(), { url: 'https://example.test/feed#two' });
	const [a, b] = await Promise.all([first, second]);
	expect(a).toEqual(b);
	expect(send).toHaveBeenCalledTimes(1);
	expect(send).toHaveBeenCalledWith('https://example.test/feed', { method: 'GET', headers: { Accept: 'application/rss+xml, */*' }, timeoutMs: 5000, maxBytes: 1048576 });
	await app.fetchRss(guest(), { url: 'https://example.test/feed' });
	expect(send).toHaveBeenCalledTimes(2);
});

test.each(['network', 'body', 'parse', 'final-url'])('releases failed %s execution and permits the next request', async failure => {
	const { app, send } = setup();
	if (failure === 'network') {
		send.mockRejectedValueOnce(new Error('private failure'));
	}
	if (failure === 'body') {
		send.mockResolvedValueOnce({ ...response(), text: async () => {
			throw Error('private body failure');
		} });
	}
	if (failure === 'parse') {
		send.mockResolvedValueOnce(response('invalid xml'));
	}
	if (failure === 'final-url') {
		send.mockResolvedValueOnce(response(rss, 'file:///tmp/rss'));
	}
	await expect(app.fetchRss(guest(), { url: 'https://example.test/feed' })).rejects.toMatchObject({ code: 'FETCH_RSS_FAILED', message: 'FETCH_RSS_FAILED' });
	await expect(app.fetchRss(guest(), { url: 'https://example.test/feed' })).resolves.toMatchObject({ title: 'Test feed' });
});

test('rejects the 33rd distinct URL while still sharing an existing execution and frees capacity', async () => {
	const { app, send } = setup();
	let release!: (value: OutboundResponse) => void;
	const pending = new Promise<OutboundResponse>(resolve => {
		release = resolve;
	});
	send.mockReturnValue(pending);
	const running = Array.from({ length: 32 }, (_, i) => app.fetchRss(guest(), { url: `https://example.test/${i}` }));
	const shared = app.fetchRss(guest(), { url: 'https://example.test/0#fragment' });
	await expect(app.fetchRss(guest(), { url: 'https://example.test/33' })).rejects.toMatchObject({ code: 'FETCH_RSS_UNAVAILABLE' });
	expect(send).toHaveBeenCalledTimes(32);
	release(response());
	await Promise.all([...running, shared]);
	await expect(app.fetchRss(guest(), { url: 'https://example.test/33' })).resolves.toHaveProperty('items');
});

test('uses API secure gate, suspension, GET/cache, validation and public error envelopes', async () => {
	const { app: application, send, readActor } = setup();
	const app = createApiEndpoints({ endpoints: createExternalResourceEndpoints(application), authenticate: async token => token ? { credential: { userId: 'user', ...(token === 'native' ? { native: true as const } : { native: false as const, permissions: new Set<string>() }) } } : null, logger: { info() {}, warn() {}, error() {} } });
	const post = (path: string, input: unknown) => app.request(`/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
	expect((await post('fetch-external-resources', { url: 'https://example.test', hash: '' })).status).toBe(400);
	expect(await (await post('fetch-external-resources', { i: 'app', url: 'https://example.test', hash: '' })).json()).toMatchObject({ error: { code: 'ACCESS_DENIED' } });
	readActor.mockResolvedValueOnce({ access: { isSuspended: true, isModerator: false, isAdministrator: false }, rateLimitFactor: 1 });
	expect(await (await post('fetch-external-resources', { i: 'native', url: 'https://example.test', hash: '' })).json()).toMatchObject({ error: { code: 'YOUR_ACCOUNT_SUSPENDED' } });
	const feed = await app.request('/api/fetch-rss?url=https%3A%2F%2Fexample.test%2Ffeed');
	expect(feed.status).toBe(200);
	expect(feed.headers.get('cache-control')).toBe('public, max-age=180');
	expect(await feed.json()).toMatchObject({ title: 'Test feed' });
	expect((await post('fetch-rss', { url: 42 })).status).toBe(400);
	send.mockRejectedValueOnce(Error('secret'));
	const failed = await post('fetch-rss', { url: 'https://example.test/fail' });
	expect(failed.status).toBe(422);
	expect(await failed.json()).toEqual({ error: { message: 'Failed to fetch RSS.', code: 'FETCH_RSS_FAILED', id: '8db5d3d8-31d7-452f-b0cc-ca3b8925de12', kind: 'server' } });
});

// Preserve the pinned source's treatment of malformed truthy fields; the JSON schema is not a runtime validator.
test('preserves source wire behavior for truthy non-string type and internal failures', async () => {
	const { app, getJson } = setup();
	getJson.mockResolvedValueOnce({ type: 5, data: 'x' });
	await expect(app.fetchResource(native(), { url: 'https://example.test', hash: hash('x') })).resolves.toEqual({ type: 5, data: 'x' });
	for (const value of [null, { type: 'text', data: {} }]) {
		getJson.mockResolvedValueOnce(value);
		await expect(app.fetchResource(native(), { url: 'https://example.test', hash: hash('x') })).rejects.toBeInstanceOf(TypeError);
	}
});

for (const item of corpus.resources) {
	test(`matches fixed external JSON source: ${item.id}`, async () => {
		const { app, getJson } = setup();
		getJson.mockImplementation(async () => {
			if (item.networkFailure) {
				throw Error('network');
			} return item.json;
		});
		let actual;
		try {
			actual = { result: await app.fetchResource(native(), { url: 'https://example.test/data', hash: hash(item.hashText) }) };
		} catch (error) {
			actual = { error: (error as { code?: string }).code ?? 'INTERNAL_ERROR' };
		}
		expect({ id: item.id, ...actual }).toEqual(observations.results.find(result => result.id === item.id));
	});
}
for (const item of corpus.urls) {
	test(`matches fixed RSS URL/parse source: ${item.id}`, async () => {
		const { app } = setup();
		let actual;
		try {
			actual = { result: await app.fetchRss(guest(), { url: item.url }) };
		} catch (error) {
			actual = { error: (error as { code: string }).code };
		}
		expect({ id: item.id, ...actual }).toEqual(observations.results.find(result => result.id === item.id));
	});
}
