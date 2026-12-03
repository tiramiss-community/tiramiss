/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { MiPage, MiPageLike, MiUser, MiMeta, MiAccessToken, MiApp } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createTestLogger as createLogger } from '../helpers/logger.js';
import { listenHttp, closeHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import type { Server } from 'node:http';
const directory = new URL('../../../../docs/superpowers/compatibility/page-likes/', import.meta.url);
const corpus = JSON.parse(readFileSync(new URL('corpus.json', directory), 'utf8')) as {
	users: { id: string; username: string; usernameLower: string; host: null }[];
	pages: (Omit<MiPage, 'updatedAt'> & { updatedAt: string })[];
	likes: { id: string; pageId: string; userId: string }[];
	cases: { id: string; endpoint: string; actor: string | null; input: object; fail?: 'row' | 'count'; parallel?: string[] }[];
};
interface Observation { id: string; results: { status?: number; result?: unknown; error?: { code: string } }[]; state: unknown; countFailures: number }
let source: { cases: Observation[] };
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let origin: string;
const diagnostics: string[] = [];
const token = (id: string) => `page${id.padEnd(12, '0')}`;
beforeAll(async () => {
	database = await createTestDatabase(); await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('page-likes-http', line => {
		diagnostics.push(line);
	}));
	await resources.dataSource.getRepository(MiMeta).insert({ id: 'singleton' });
	await resources.dataSource.getRepository(MiUser).insert(corpus.users.map(user => ({ ...user, token: token(user.id) })));
	if (process.env.BACKEND_NEXT_UPSTREAM_PATH) {
		const observed = execFileSync(process.execPath, [new URL('source-probe.mjs', directory).pathname, '--pg'], {
			input: JSON.stringify({ database: database.config.database }), encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024,
			env: { ...process.env, UPSTREAM_ROOT: process.env.BACKEND_NEXT_UPSTREAM_PATH },
		});
		if (process.env.PAGE_LIKES_WRITE_OBSERVATIONS === '1') {
			writeFileSync(new URL('observations.json', directory), observed);
		} else {
			expect(JSON.parse(observed)).toEqual(JSON.parse(readFileSync(new URL('observations.json', directory), 'utf8')));
		}
	}
	source = JSON.parse(readFileSync(new URL('observations.json', directory), 'utf8')) as typeof source;
	app = createBackendHttpApp(resources, database.config); server = await listenHttp(app, { port: 0 });
	origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	if (app) {
		await drainHttpAppWork(app);
	}
	await resources?.close(); await database?.close();
});

async function reset() {
	const pages = resources.dataSource.getRepository(MiPage);
	await pages.createQueryBuilder().delete().execute();
	for (const page of corpus.pages) {
		await pages.insert({ ...page, updatedAt: new Date(page.updatedAt) });
	}
	await resources.dataSource.getRepository(MiPageLike).insert(corpus.likes);
}

async function call(endpoint: string, input: unknown, bearer: string | null = token('bob')) {
	return fetch(`${origin}/api/${endpoint}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(input) });
}

function identity(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(identity);
	}
	if (value && typeof value === 'object') {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === 'user' && item ? { id: (item as { id: string }).id, username: (item as { username: string }).username } : identity(item)]));
	}
	return value;
}

for (const c of corpus.cases) {
	test(`normal HTTP and PG match pinned Page source: ${c.id}`, async () => {
		await reset();
		const expected = source.cases.find(row => row.id === c.id)!;
		const likes = resources.dataSource.getRepository(MiPageLike);
		if (c.fail) {
			await resources.dataSource.query(`CREATE FUNCTION fail_page_like_http() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture failure'; END $$`);
			await resources.dataSource.query(`CREATE TRIGGER page_like_http_failure BEFORE ${c.fail === 'count' ? 'UPDATE ON page' : 'INSERT OR DELETE ON page_like'} FOR EACH ROW EXECUTE FUNCTION fail_page_like_http()`);
		}
		let reads = 0;
		let release!: () => void;
		const barrier = new Promise<void>(resolve => {
			release = resolve;
		});
		const originalRead = likes.findOneBy.bind(likes);
		const spy = c.parallel ? vi.spyOn(likes, 'findOneBy').mockImplementation(async (...args) => {
			const result = await originalRead(...args);
			if (++reads === c.parallel!.length) {
				release();
			}
			await barrier;
			return result;
		}) : null;
		const start = diagnostics.length;
		let responses: Response[];
		try {
			responses = await Promise.all((c.parallel ?? [c.actor]).map(actor => call(c.endpoint, c.input, actor ? token(actor) : null).finally(release)));
			await drainHttpAppWork(app);
		} finally {
			spy?.mockRestore();
			if (c.fail) {
				await resources.dataSource.query(`DROP TRIGGER page_like_http_failure ON ${c.fail === 'count' ? 'page' : 'page_like'}`);
				await resources.dataSource.query('DROP FUNCTION fail_page_like_http()');
			}
		}
		expect(responses.map(response => response.status).sort()).toEqual(expected.results.map(result => result.error ? result.error.code === 'INTERNAL_ERROR' ? 500 : 400 : result.status).sort());
		const results = await Promise.all(responses.map(async response => {
			const body = response.status === 204 ? undefined : await response.json();
			if (body?.error) {
				expect(body.error.kind).toEqual(['INVALID_PARAM', 'INTERNAL_ERROR'].includes(body.error.code) ? expect.any(String) : 'client');
				delete body.error.kind;
			}
			return response.ok ? { status: response.status, ...(body === undefined ? {} : { result: identity(body) }) } : { error: body.error };
		}));
		const normalizeError = (results: unknown[]) => results.map(item => {
			const row = item as { error?: { code: string; id?: string; message?: string } };
			return row.error && ['INTERNAL_ERROR', 'INVALID_PARAM'].includes(row.error.code) ? { error: { code: row.error.code } } : item;
		}).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
		expect(normalizeError(results)).toEqual(normalizeError(expected.results));
		expect({
			likes: (await likes.find({ order: { pageId: 'ASC', userId: 'ASC' } })).map(({ pageId, userId }) => ({ pageId, userId })),
			counts: (await resources.dataSource.getRepository(MiPage).find({ order: { id: 'ASC' } })).map(({ id, likedCount }) => ({ id, likedCount })),
		}).toEqual(expected.state);
		expect(diagnostics.slice(start).filter(line => line.includes('page.count-update-failed'))).toHaveLength(expected.countFailures);
	});
}

test('saved like is reflected in next show, page-likes and unlike, without notifications', async () => {
	await reset();
	const pageId = corpus.pages[0].id;
	const count = async () => (await resources.dataSource.query('SELECT count(*)::int AS count FROM backend_internal.notification'))[0].count;
	const before = await count();
	expect((await call('pages/like', { pageId })).status).toBe(204);
	await drainHttpAppWork(app);
	expect(await (await call('pages/show', { pageId })).json()).toMatchObject({ isLiked: true, likedCount: 1 });
	expect(await (await call('i/page-likes', {})).json()).toEqual(expect.arrayContaining([expect.objectContaining({ page: expect.objectContaining({ id: pageId, isLiked: true }) })]));
	expect((await call('pages/unlike', { pageId })).status).toBe(204);
	await drainHttpAppWork(app);
	expect(await (await call('pages/show', { pageId })).json()).toMatchObject({ isLiked: false, likedCount: 0 });
	expect(await count()).toBe(before);
});

test('required credentials, app scopes, suspended and moved gate precede input; public lists accept guest', async () => {
	await reset();
	const pageId = corpus.pages[0].id;
	for (const endpoint of ['pages/like', 'pages/unlike', 'i/pages', 'i/page-likes']) {
		expect((await call(endpoint, {}, null)).status).toBe(401);
	}
	expect((await call('pages/featured', {}, 'invalid')).status).toBe(401);
	for (const endpoint of ['pages/featured', 'users/pages']) {
		expect((await call(endpoint, { userId: 'alice' }, null)).status).toBe(200);
	}
	await resources.dataSource.getRepository(MiApp).insert({ id: 'pageapp', userId: 'bob', name: 'Page app', description: '', secret: 'pageappsecret', permission: ['read:pages', 'read:page-likes', 'write:page-likes'] });
	await resources.dataSource.getRepository(MiAccessToken).insert({ id: 'pagetoken', token: 'page-app-token', hash: 'page-app-hash', userId: 'bob', appId: 'pageapp', permission: [] });
	expect((await call('pages/like', { pageId }, 'page-app-hash')).status).toBe(204);
	expect((await call('i/pages', {}, 'page-app-hash')).status).toBe(200);
	expect((await call('i/page-likes', {}, 'page-app-hash')).status).toBe(200);
	await resources.dataSource.getRepository(MiApp).update('pageapp', { permission: [] });
	await resources.dataSource.getRepository(MiAccessToken).update('pagetoken', { permission: ['write:page-likes'] });
	expect(await (await call('pages/unlike', { pageId }, 'page-app-hash')).json()).toHaveProperty('error.code', 'PERMISSION_DENIED');
	const scopeBeforeInput = await call('pages/unlike', {}, 'page-app-hash');
	expect(scopeBeforeInput.status).toBe(403);
	expect(await scopeBeforeInput.json()).toHaveProperty('error.code', 'PERMISSION_DENIED');
	await resources.dataSource.getRepository(MiUser).update('bob', { isSuspended: true, movedToUri: 'https://elsewhere/users/bob' });
	for (const bearer of [token('bob'), 'page-app-hash']) {
		const response = await call('pages/unlike', {}, bearer);
		expect(response.status).toBe(403);
		expect(await response.json()).toHaveProperty('error.code', 'YOUR_ACCOUNT_SUSPENDED');
	}
	expect((await call('pages/featured', {})).status).toBe(200);
	await resources.dataSource.getRepository(MiUser).update('bob', { isSuspended: false, movedToUri: 'https://elsewhere/users/bob' });
	for (const endpoint of ['pages/like', 'pages/unlike']) {
		for (const bearer of [token('bob'), 'page-app-hash']) {
			const response = await call(endpoint, {}, bearer);
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({ error: { code: 'YOUR_ACCOUNT_MOVED', kind: 'permission', id: '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31' } });
		}
	}
	expect((await call('i/page-likes', {})).status).toBe(200);
	await resources.dataSource.getRepository(MiUser).update('bob', { movedToUri: null });
});
