/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { createBrowserToolsSource } from '../helpers/browser-tools-source.js';
import { createHttpAppFixture } from '../helpers/backend-http-fixture.js';
import { testConfig } from '../helpers/database.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { listenHttp, closeHttp } from '../../src/processes/http.js';

const cases = ['bios', 'cli'].flatMap(page => ['GET', 'HEAD'].flatMap(method => [
	{ page, method, suffix: '', accept: 'text/html' },
	{ page, method, suffix: '?version=ignored&lang=ja', accept: 'application/activity+json' },
]));

test.each(cases)('$method /$page with query $suffix preserves pinned tool HTML and client headers', async input => {
	const { resources } = createHttpAppFixture();
	const source = createBrowserToolsSource();
	let server: Awaited<ReturnType<typeof listenHttp>> | undefined;
	const observe = async (port: number) => {
		const response = await fetch(`http://127.0.0.1:${port}/${input.page}${input.suffix}`, { method: input.method, headers: { accept: input.accept } });
		return {
			status: response.status,
			headers: Object.fromEntries(['content-type', 'cache-control', 'x-frame-options', 'location', 'clear-site-data', 'set-cookie'].map(name => [name, response.headers.get(name)])),
			body: await response.text(),
		};
	};
	try {
		await source.listen({ port: 0, host: '127.0.0.1' });
		server = await listenHttp(createBackendHttpApp(resources, { ...testConfig(), url: 'https://example.test' }), { port: 0 });
		const expected = await observe((source.server.address() as { port: number }).port);
		expect(expected.status).toBe(200);
		expect(expected.headers['x-frame-options']).toBe('DENY');
		expect(expected.body.length > 0).toBe(input.method === 'GET');
		expect(await observe((server.address() as { port: number }).port)).toEqual(expected);
	} finally {
		server?.closeAllConnections();
		source.server.closeAllConnections();
		await Promise.all([server ? closeHttp(server) : Promise.resolve(), source.close()]);
	}
});

test.each(['bios', 'cli'])('/%s links to available dedicated static assets', async page => {
	const { resources } = createHttpAppFixture();
	const server = await listenHttp(createBackendHttpApp(resources, { ...testConfig(), url: 'https://example.test' }), { port: 0 });
	const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	try {
		const response = await fetch(`${origin}/${page}`);
		expect(response.headers.get('strict-transport-security')).toBe('max-age=15552000; preload');
		const html = await response.text();
		for (const extension of ['css', 'js']) {
			const path = `/static-assets/misc/${page}.${extension}`;
			expect(html).toContain(`"${path}"`);
			const asset = await fetch(origin + path);
			expect(asset.status).toBe(200);
			expect(Buffer.from(await asset.arrayBuffer())).toEqual(readFileSync(new URL(`../../assets/misc/${page}.${extension}`, import.meta.url)));
		}
	} finally {
		server.closeAllConnections();
		await closeHttp(server);
	}
});
