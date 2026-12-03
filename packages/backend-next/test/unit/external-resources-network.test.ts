/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createExternalResources } from '../../src/modules/external-resources/public.js';
import { createAccessRequest } from '../../src/modules/access/public.js';
import { createOutboundHttpClient } from '../../src/composition/outbound-http.js';
import type { AddressInfo, Socket } from 'node:net';
const feed = '<?xml version="1.0"?><rss version="2.0"><channel><title>Network feed</title></channel></rss>';
const requests: { path: string; accept?: string; userAgent?: string }[] = [];
const sockets = new Set<Socket>();
let held = true;
const server = createServer((req, res) => {
	requests.push({ path: req.url!, accept: req.headers.accept, userAgent: req.headers['user-agent'] });
	if (req.url === '/redirect') {
		res.writeHead(302, { Location: '/feed' }); res.end(); return;
	}
	if (req.url === '/large') {
		res.end('x'.repeat(1048577)); return;
	}
	if (req.url === '/large-json') {
		res.end(JSON.stringify({ type: 'text', data: 'x'.repeat(262144) })); return;
	}
	if (req.url === '/invalid-json') {
		res.end('{'); return;
	}
	if (req.url === '/invalid-rss') {
		res.end('not xml'); return;
	}
	if (req.url === '/failure') {
		res.writeHead(500); res.end('private diagnostic'); return;
	}
	if (req.url === '/disconnect') {
		req.socket.destroy(); return;
	}
	if (req.url === '/held' && held) {
		res.writeHead(200); res.write(' '); return;
	}
	if (req.url === '/json') {
		res.end(JSON.stringify({ type: 'text', data: 'network\r\ndata' })); return;
	}
	res.end(feed);
});
server.on('connection', socket => {
	sockets.add(socket); socket.on('close', () => sockets.delete(socket));
});
let origin: string;
const http = createOutboundHttpClient({ userAgent: 'Misskey/external-resource-test', outboundHttp: { allowedPrivateNetworks: ['127.0.0.1/32'] } }, { checkPrivateAddress: true });
const app = createExternalResources({ ...http, readActor: async () => ({ access: { isSuspended: false, isModerator: false, isAdministrator: false }, rateLimitFactor: 1 }), limit: async () => {} });
const guest = () => createAccessRequest({}, null);
const native = () => createAccessRequest({ requireCredential: true, secure: true }, { userId: 'user', native: true });
beforeAll(async () => {
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
	for (const socket of sockets) {
		socket.destroy();
	} await Promise.all([http.close(), new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))]);
});

test('real transport follows redirects with source Accept and user agent, and hashes JSON', async () => {
	await expect(app.fetchRss(guest(), { url: `${origin}/redirect` })).resolves.toMatchObject({ title: 'Network feed', items: [] });
	expect(requests.slice(-2).map(item => item.path)).toEqual(['/redirect', '/feed']);
	expect(requests.at(-1)).toMatchObject({ accept: 'application/rss+xml, */*', userAgent: 'Misskey/external-resource-test' });
	await expect(app.fetchResource(native(), { url: `${origin}/json`, hash: createHash('sha512').update('network\ndata').digest('hex') })).resolves.toEqual({ type: 'text', data: 'network\r\ndata' });
});

test.each(['/large', '/invalid-rss', '/failure', '/disconnect'])('real RSS %s fails and the next request succeeds', async path => {
	await expect(app.fetchRss(guest(), { url: origin + path })).rejects.toMatchObject({ code: 'FETCH_RSS_FAILED' });
	await expect(app.fetchRss(guest(), { url: `${origin}/feed` })).resolves.toHaveProperty('items');
});

test('RSS timeout covers a stalled response body and releases the same URL', async () => {
	const started = Date.now();
	await expect(app.fetchRss(guest(), { url: `${origin}/held` })).rejects.toMatchObject({ code: 'FETCH_RSS_FAILED' });
	expect(Date.now() - started).toBeGreaterThanOrEqual(4500);
	held = false;
	await expect(app.fetchRss(guest(), { url: `${origin}/held` })).resolves.toMatchObject({ title: 'Network feed' });
});

test.each(['/large-json', '/invalid-json'])('external JSON %s keeps transport/parse failures internal', async path => {
	await expect(app.fetchResource(native(), { url: origin + path, hash: '' })).rejects.toBeInstanceOf(Error);
	await expect(app.fetchResource(native(), { url: `${origin}/json`, hash: createHash('sha512').update('network\ndata').digest('hex') })).resolves.toHaveProperty('data');
});

test('uses the existing private-address rejection without making a server request', async () => {
	const client = createOutboundHttpClient({ userAgent: 'test', outboundHttp: {} }, { checkPrivateAddress: true });
	try {
		const blocked = createExternalResources({ ...client, readActor: async () => ({ access: { isSuspended: false, isModerator: false, isAdministrator: false }, rateLimitFactor: 1 }), limit: async () => {} });
		const count = requests.length;
		await expect(blocked.fetchRss(guest(), { url: `${origin}/feed` })).rejects.toMatchObject({ code: 'FETCH_RSS_FAILED' });
		expect(requests).toHaveLength(count);
	} finally {
		await client.close();
	}
});
