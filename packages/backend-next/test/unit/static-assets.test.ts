/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createHash } from 'node:crypto';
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
const corpus = JSON.parse(await readFile(new URL('corpus.json', directory), 'utf8')) as { files: Record<string, string>; cases: Case[]; proxyCases: Case[] };
const observations = JSON.parse(await readFile(new URL('observations.json', directory), 'utf8')) as { cases: { id: string; mode: string; status: number; headers: Record<string, string | null>; body: string }[] };
let assets: string;
let fixtureRoots: StaticAssetRoots;
const servers: ReturnType<typeof serve>[] = [];
const ports: Record<string, number> = {};
let fakePort: number;
let fakeClosed = false;
const fake = createServer(async (req, res) => {
	const chunks: Buffer[] = [];
	for await (const chunk of req) {
		chunks.push(chunk);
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
		const app = createStaticAssetsHttp({ url: 'http://127.0.0.1:3000' }, { roots, built, vitePort: String(fakeAddress.port), embedVitePort: String(fakeAddress.port) });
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
	if (!fakeClosed) {
		await new Promise<void>(resolve => fake.close(() => resolve()));
	}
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

for (const [mode, cases] of [['built', corpus.cases], ['proxy', corpus.proxyCases]] as const) {
	for (const item of cases) {
		test(`static HTTP matches pinned registrations ${mode}: ${item.id}`, async () => {
			if (item.unavailable && !fakeClosed) {
				await new Promise<void>(resolve => fake.close(() => resolve()));
				fakeClosed = true;
			}
			if (item.remove) {
				await rm(join(assets, item.remove));
			}
			const expected = observations.cases.find(row => row.mode === mode && row.id === item.id)!;
			const response = await new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>((resolve, reject) => {
				const req = request({ hostname: '127.0.0.1', port: ports[mode], path: item.path, method: item.method, headers: item.headers }, async res => {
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
			expect({ id: item.id, mode, status: response.status, headers: Object.fromEntries(Object.keys(expected.headers).map(name => [name, response.headers[name] ?? null])), body: response.body.replaceAll(assets, '<assets>').replaceAll(`127.0.0.1:${fakePort}`, '127.0.0.1:<vite-port>') }).toEqual(expected);
		});
	}
}
