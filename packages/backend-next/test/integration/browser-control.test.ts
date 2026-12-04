/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createBrowserControlSource } from '../helpers/browser-control-source.js';
import { createHttpAppFixture as fixture } from '../helpers/backend-http-fixture.js';
import { testConfig } from '../helpers/database.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { listenHttp, closeHttp } from '../../src/processes/http.js';

const browserControlCases: { path: string; method: string; headers: Record<string, string>; body?: string | Uint8Array<ArrayBuffer>; url?: string; chunked?: boolean }[] = [
	...['GET', 'POST', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'PROPFIND', 'QUERY'].map(method => ({ path: '/api/clear-browser-cache', method, headers: {} })),
	{ path: '/api/clear-browser-cache', method: 'OPTIONS', headers: { Origin: 'https://elsewhere.test', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'Content-Type' } },
	{ path: '/api/clear-browser-cache', method: 'OPTIONS', headers: { Origin: 'https://elsewhere.test' } },
	...[1, 1048577].flatMap(size => [false, true].map(chunked => ({
		path: '/api/clear-browser-cache', method: 'POST', headers: {}, body: new Uint8Array(size), chunked,
	}))),
	...['POST', 'PUT', 'PATCH', 'DELETE', 'QUERY'].flatMap(method => [
		{ headers: { 'Content-Type': 'application/json' }, body: '{}' },
		{ headers: { 'Content-Type': 'application/json' }, body: '{' },
		{ headers: { 'Content-Type': 'application/json' }, body: '' },
		{ headers: { 'Content-Type': 'application/json' }, body: '{"__proto__":{}}' },
		{ headers: { 'Content-Type': 'application/json' }, body: '{"constructor":{"prototype":{}}}' },
		{ headers: { 'Content-Type': 'text/plain' }, body: 'clear' },
		{ headers: { 'Content-Type': 'application/xml' }, body: '<clear/>' },
		{ headers: { 'Content-Type': 'application/xml' }, body: 'x'.repeat(1048577) },
		{ headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: '\uFEFF{}' },
		{ headers: { 'Content-Type': 'multipart/form-data' }, body: 'ignored without parsing' },
		{ headers: { 'Content-Type': 'application/json' }, body: ' '.repeat(1048577) },
	].map(input => ({ path: '/api/clear-browser-cache', method, ...input }))),
	...['GET', 'HEAD'].flatMap(method => [undefined, 'https://example.test', 'http://example.test', 'https://elsewhere.test', 'https://example.test:444', 'https://example.test:443', 'null', 'malformed'].map(origin => ({
		path: '/flush?return=ignored', method, headers: origin === undefined ? {} : { Origin: origin },
	}))),
	...['http://example.test:3000', 'https://example.test:444'].flatMap(url => [undefined, url, 'https://example.test', 'https://example.test:3000'].map(origin => ({
		url, path: '/flush', method: 'GET', headers: origin === undefined ? {} : { Origin: origin },
	}))),
	...['GET', 'HEAD'].map(method => ({ path: '/streaming?i=ignored', method, headers: {} })),
];

test.each(browserControlCases.map((input, index) => ({ ...input, id: index + 1 })))('browser control source comparison over listening HTTP: case $id $method $path', async input => {
	const { resources } = fixture();
	const config = { ...testConfig(), url: input.url ?? 'https://example.test' };
	const source = createBrowserControlSource(config.url);
	await source.listen({ port: 0, host: '127.0.0.1' });
	const server = await listenHttp(createBackendHttpApp(resources, config), { port: 0 });
	const selectedHeaders = ['content-type', 'cache-control', 'clear-site-data', 'set-cookie', 'access-control-allow-origin', 'access-control-allow-methods', 'access-control-allow-headers', 'vary', 'x-frame-options'];
	const observe = async (port: number) => {
		const body = input.chunked ? new ReadableStream({ start(controller) {
			controller.enqueue(input.body);
			controller.close();
		} }) : input.body;
		const init = { method: input.method, headers: input.headers, body, ...(input.chunked ? { duplex: 'half' } : {}) };
		const response = await fetch(`http://127.0.0.1:${port}${input.path}`, init);
		return {
			status: response.status,
			headers: Object.fromEntries(selectedHeaders.map(name => [name, response.headers.get(name)])),
			body: (await response.text()).replace(/ERROR ID: [a-f0-9-]{36}/g, 'ERROR ID: CORRELATION_ID'),
		};
	};
	try {
		const expected = await observe((source.server.address() as { port: number }).port);
		expect(await observe((server.address() as { port: number }).port)).toEqual(expected);
	} finally {
		// Responses are consumed above; close test-owned sockets instead of waiting for unread request bodies to time out.
		server.closeAllConnections();
		source.server.closeAllConnections();
		await Promise.all([closeHttp(server), source.close()]);
	}
});
