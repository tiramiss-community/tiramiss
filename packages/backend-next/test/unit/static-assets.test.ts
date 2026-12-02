/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { serve } from '@hono/node-server';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createStaticAssetsHttp } from '../../src/composition/static-assets-http.js';
import type { StaticAssetRoots } from '../../src/platform/static-assets.js';

const directory = new URL('../../../../docs/superpowers/compatibility/static-assets/', import.meta.url);
interface Case { id: string; path: string; method?: string; headers?: Record<string, string>; body?: string; remove?: string; unavailable?: boolean }
const corpus = JSON.parse(await readFile(new URL('corpus.json', directory), 'utf8')) as { files: Record<string, string>; cases: Case[]; proxyCases: Case[]; proxyHeadersTimeoutMs: number };
const observations = JSON.parse(await readFile(new URL('observations.json', directory), 'utf8')) as { cases: { id: string; mode: string; status: number; headers: Record<string, string | null>; body: string }[] };
let assets: string;
let fixtureRoots: StaticAssetRoots;
const servers: ReturnType<typeof serve>[] = [];
const ports: Record<string, number> = {};
let fakePort: number;
let unavailablePort: number;
const attempts = new Map<string, number>();
const fake = createServer(async (req, res) => {
	const chunks: Buffer[] = [];
	for await (const chunk of req) {
		chunks.push(chunk);
	}
	if (req.url === '/vite/timeout') {
		return;
	}
	if (req.url?.startsWith('/vite/retry/')) {
		const attempt = (attempts.get(req.url) ?? 0) + 1;
		attempts.set(req.url, attempt);
		const status = req.url.endsWith('/exhausted') || (req.url.endsWith('/transient') && attempt < 3) || req.url.endsWith('/post') || req.url.endsWith('/content-length-zero') ? 503 : 200;
		const body = JSON.stringify({ method: req.method, attempt });
		res.writeHead(status, { 'content-type': 'application/json', 'retry-after': '0', 'content-length': Buffer.byteLength(body) });
		res.end(body);
		return;
	}
	if (req.url === '/vite/header-echo') {
		const body = JSON.stringify({ nominated: req.headers['x-connection-diagnostic'] ?? null, extra: req.headers['x-remove'] ?? null, endToEnd: req.headers['x-end-to-end'] });
		res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
		res.end(body);
		return;
	}
	if (req.url === '/vite/response-headers') {
		res.writeHead(200, { connection: 'X-Connection-Diagnostic', 'x-connection-diagnostic': 'source-http1-preserves', 'x-end-to-end': 'retain', 'content-length': '0' });
		res.end();
		return;
	}
	if (req.url!.startsWith('/vite/status/')) {
		res.writeHead(Number(req.url!.split('/').pop()), { 'x-vite-fixture': 'yes', 'content-length': '0' });
		res.end();
		return;
	}
	const body = JSON.stringify({ method: req.method, url: req.url, body: Buffer.concat(chunks).toString() });
	res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body), 'x-vite-fixture': 'yes' });
	res.end(body);
});

beforeAll(async () => {
	assets = await mkdtemp(join(tmpdir(), 'static-assets-test-'));
	for (const [path, content] of Object.entries(corpus.files)) {
		const target = join(assets, path);
		await mkdir(dirname(target), { recursive: true });
		await writeFile(target, content);
		await utimes(target, 946684800, 946684800);
	}
	await new Promise<void>(resolve => fake.listen(0, '127.0.0.1', resolve));
	const fakeAddress = fake.address();
	if (!fakeAddress || typeof fakeAddress === 'string') {
		throw new Error('Expected TCP');
	}
	fakePort = fakeAddress.port;
	const roots = Object.fromEntries(['staticAssets', 'clientAssets', 'assets', 'frontendViteOut', 'frontendEmbedViteOut', 'swAssets', 'tarball'].map(name => [name, join(assets, name)])) as unknown as StaticAssetRoots;
	fixtureRoots = roots;
	for (const built of [true, false]) {
		const app = createStaticAssetsHttp({ url: 'http://127.0.0.1:3000' }, { roots, built, vitePort: String(fakeAddress.port), embedVitePort: String(fakeAddress.port), headersTimeoutMs: corpus.proxyHeadersTimeoutMs });
		const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
		servers.push(server);
		if (!server.listening) {
			await new Promise<void>(resolve => server.once('listening', resolve));
		}
		const address = server.address();
		if (!address || typeof address === 'string') {
			throw new Error('Expected TCP');
		}
		ports[built ? 'built' : 'proxy'] = address.port;
	}
});

afterAll(async () => {
	for (const server of servers) {
		await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
	}
	await new Promise<void>(resolve => fake.close(() => resolve()));
	if (assets) {
		await rm(assets, { recursive: true, force: true });
	}
});

test('embed manifest alone selects static serving for both Vite builds', async () => {
	const config = { url: 'http://127.0.0.1:3000' };
	const overrides = { roots: fixtureRoots, vitePort: String(fakePort), embedVitePort: String(fakePort) };
	const manifest = join(fixtureRoots.frontendEmbedViteOut, 'manifest.json');
	for (const prefix of ['vite', 'embed_vite']) {
		const response = await createStaticAssetsHttp(config, overrides).request(`/${prefix}/test.js?v=1`);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ url: `/${prefix}/test.js?v=1` });
	}
	await writeFile(manifest, '{}');
	try {
		for (const prefix of ['vite', 'embed_vite']) {
			const response = await createStaticAssetsHttp(config, overrides).request(`/${prefix}/test.js?v=1`);
			expect(response.status).toBe(301);
			expect(response.headers.get('location')).toBe(`/${prefix}/test.js`);
		}
	} finally {
		await rm(manifest);
	}
});

test('standalone backend-next assets match their fixed input and licensing manifest', async () => {
	const manifest = JSON.parse(await readFile(new URL('asset-inputs.json', directory), 'utf8')) as { files: { path: string; sha256: string }[] };
	expect(manifest.files.length).toBeGreaterThan(30);
	for (const { path, sha256 } of manifest.files) {
		const bytes = await readFile(new URL(`../../assets/${path}`, import.meta.url));
		expect(createHash('sha256').update(bytes).digest('hex')).toBe(sha256);
	}
});

async function prepareUnavailableProxy() {
	const reservation = createServer();
	const listening = once(reservation, 'listening');
	reservation.listen(0, '127.0.0.1');
	await listening;
	try {
		unavailablePort = (reservation.address() as { port: number }).port;
		const app = createStaticAssetsHttp({ url: 'http://127.0.0.1:3000' }, {
			roots: fixtureRoots, built: false, vitePort: String(unavailablePort), embedVitePort: String(unavailablePort), headersTimeoutMs: corpus.proxyHeadersTimeoutMs,
		});
		const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
		servers.push(server);
		if (!server.listening) {
			await new Promise<void>(resolve => server.once('listening', resolve));
		}
		ports.unavailable = (server.address() as { port: number }).port;
	} finally {
		// Reserve the unused upstream port until the isolated request fixture is ready.
		await new Promise<void>(resolve => reservation.close(() => resolve()));
	}
	await new Promise<void>(resolve => setImmediate(resolve));
}

for (const [mode, cases] of [['built', corpus.cases], ['proxy', corpus.proxyCases]] as const) {
	for (const item of cases) {
		test(`static HTTP matches pinned registrations ${mode}: ${item.id}`, async () => {
			if (item.unavailable && ports.unavailable === undefined) {
				await prepareUnavailableProxy();
			}
			if (item.remove) {
				await rm(join(assets, item.remove));
			}
			const expected = observations.cases.find(row => row.mode === mode && row.id === item.id)!;
			const response = await new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>((resolve, reject) => {
				const req = request({ hostname: '127.0.0.1', port: item.unavailable ? ports.unavailable : ports[mode], path: item.path, method: item.method, headers: item.headers }, async res => {
					const chunks: Buffer[] = [];
					for await (const chunk of res) {
						chunks.push(chunk);
					}
					resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks).toString() });
				});
				req.on('error', reject);
				req.end(item.body);
			});
			if (item.remove) {
				await writeFile(join(assets, item.remove), corpus.files[item.remove]);
				await utimes(join(assets, item.remove), 946684800, 946684800);
			}
			expect({ id: item.id, mode, status: response.status, headers: Object.fromEntries(Object.keys(expected.headers).map(name => [name, response.headers[name] ?? null])), body: response.body.replaceAll(assets, '<assets>').replaceAll(`127.0.0.1:${item.unavailable ? unavailablePort : fakePort}`, '127.0.0.1:<vite-port>') }).toEqual(expected);
		});
	}
}

test('Vite header deadline stops after headers while a response body is still streaming', async () => {
	const { proxyVite } = await import('../../src/platform/static-assets.js');
	const slow = createServer((_request, response) => {
		response.writeHead(200, { 'Content-Type': 'text/plain' });
		response.flushHeaders();
		setTimeout(() => response.end('delayed body'), 350);
	});
	await new Promise<void>(resolve => slow.listen(0, '127.0.0.1', resolve));
	try {
		const upstream = new URL(`http://127.0.0.1:${(slow.address() as { port: number }).port}`);
		const response = await proxyVite(new Request(upstream), '/vite/test.js', upstream, 200);
		expect(await response.text()).toBe('delayed body');
	} finally {
		await new Promise<void>(resolve => slow.close(() => resolve()));
	}
});

test('Vite header wait ends when the client aborts and releases the upstream connection', async () => {
	const { proxyVite } = await import('../../src/platform/static-assets.js');
	let arrived: () => void;
	const waiting = new Promise<void>(resolve => {
		arrived = resolve;
	});
	const stalled = createServer(() => arrived());
	await new Promise<void>(resolve => stalled.listen(0, '127.0.0.1', resolve));
	try {
		const upstream = new URL(`http://127.0.0.1:${(stalled.address() as { port: number }).port}`);
		const controller = new AbortController();
		const work = proxyVite(new Request(upstream, { signal: controller.signal }), '/vite/test.js', upstream, 1000);
		const rejection = expect(work).rejects.toMatchObject({ name: 'AbortError' });
		await waiting;
		controller.abort();
		await rejection;
	} finally {
		await new Promise<void>(resolve => stalled.close(() => resolve()));
	}
});

test('Vite retry releases a discarded 503 body that does not finish', async () => {
	const { proxyVite } = await import('../../src/platform/static-assets.js');
	let attempts = 0;
	const stalled = createServer((_request, response) => {
		attempts++;
		if (attempts === 1) {
			response.writeHead(503, { 'Content-Length': '1000', 'Retry-After': '0' });
			response.write('unfinished');
		} else {
			response.end('recovered');
		}
	});
	await new Promise<void>(resolve => stalled.listen(0, '127.0.0.1', resolve));
	const controller = new AbortController();
	const deadline = setTimeout(() => controller.abort(), 500);
	try {
		const upstream = new URL(`http://127.0.0.1:${(stalled.address() as { port: number }).port}`);
		const response = await proxyVite(new Request(upstream, { signal: controller.signal }), '/vite/test.js', upstream, 1000);
		expect(await response.text()).toBe('recovered');
		expect(attempts).toBe(2);
	} finally {
		clearTimeout(deadline);
		await new Promise<void>(resolve => stalled.close(() => resolve()));
	}
});
