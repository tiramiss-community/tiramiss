/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Hono } from 'hono';
import { createBrowserControlSource } from '../../helpers/browser-control-source.js';
import { listenHttp, closeHttp } from '../../../src/processes/http.js';
import { expect, test, vi } from 'vitest';
import { createBackendHttpApp } from '../../../src/composition/http-app.js';
import { createRoleHttpApp } from '../../../src/composition/role-http.js';
import { createBackendHttpApp as legacy } from '../../../src/composition/note-http.js';
import { testConfig } from '../../helpers/database.js';
import type { RuntimeResources } from '../../../src/composition/create-runtime.js';

function fixture() {
	const events: string[] = [];
	const repository = { find: vi.fn(async () => [{ federation: 'all' }]), findOne: vi.fn(async () => null), findOneBy: vi.fn(async () => null), findOneByOrFail: vi.fn(async () => ({ federation: 'all' })), findBy: vi.fn(async () => []) };
	const resources = {
		defaultRolePolicies: { updateDefaultPolicies: vi.fn() },
		meta: { fetch: async () => (await repository.find())[0] },
		outboundHttp: { send: vi.fn() },
		instanceAdministration: { updateInstance: vi.fn(), refreshMetadata: vi.fn() },
		dataSource: { manager: { getRepository: () => repository } },
		logger: { error: vi.fn() },
		roleMaterials: { get changes() {
			events.push('role'); return {};
		} },
		actorInstanceRegistration: { start: () => {
			throw new Error('unexpected actor instance mutation');
		} },
		userHashtags: { start: () => {
			throw new Error('unexpected actor mutation');
		} },
		notePostSave: { start: vi.fn() },
		noteCharts: { users: { update: vi.fn(), read: vi.fn(async () => ({ local: { total: [0] } })) }, read: vi.fn(async () => ({ local: { total: [0] } })) },
		notePostDelete: { get start() {
			events.push('note'); return vi.fn();
		} },
	} as unknown as RuntimeResources;
	return { resources, events, repository };
}

test('composed app retains Role, Actor, Note, optional queue and unknown route behavior', async () => {
	const { resources, events } = fixture();
	const config = testConfig();
	const queue = new Hono().post('/api/test-queue', c => c.text('queue'));
	const app = createBackendHttpApp(resources, config, queue);
	expect(events).toEqual(['note', 'role', 'role']);
	expect(legacy).toBe(createBackendHttpApp);
	expect([...new Set(app.routes.map(route => route.path))]).toEqual([
		'/*', '/api/clear-browser-cache', '/flush', '/streaming', '/healthz', '/healthz/', '/api/*', '/api/retention', '/api/charts/users', '/api/notes/state', '/api/notes/show-partial-bulk',
		'/api/charts/notes', '/api/charts/user/notes',
		'/api/i/registry/get', '/api/i/registry/get-all', '/api/i/registry/get-detail', '/api/i/registry/keys', '/api/i/registry/keys-with-type', '/api/i/registry/remove', '/api/i/registry/scopes-with-domain', '/api/i/registry/set',
		'/api/admin/roles/show', '/api/admin/roles/update', '/api/admin/roles/create', '/api/admin/roles/delete', '/api/admin/roles/list', '/api/admin/roles/update-default-policies', '/api/roles/list', '/api/roles/show',
		'/api/users/update-memo', '/api/bubble-game/register', '/api/bubble-game/ranking', '/api/sw/register', '/api/sw/show-registration', '/api/sw/update-registration', '/api/sw/unregister', '/api/invite/create', '/api/invite/delete', '/api/invite/limit', '/api/invite/list', '/api/admin/invite/create', '/api/admin/invite/list', '/api/admin/promo/create', '/api/promo/read', '/api/reversi/games', '/api/reversi/show-game', '/api/reversi/verify', '/api/reversi/match', '/api/reversi/cancel-match', '/api/reversi/invitations',
		'/api/reversi/surrender',
		'/api/notes/translate', '/api/hashtags/list', '/api/hashtags/search', '/api/hashtags/show', '/api/announcements', '/api/announcements/show', '/api/i/read-announcement', '/api/admin/announcements/list', '/api/users/relation',
		'/api/drive/files/show', '/api/drive/files/find', '/api/drive/files/find-by-hash', '/api/drive/files/check-existence', '/api/admin/drive/show-file', '/api/drive', '/api/drive/files', '/api/drive/stream', '/api/drive/folders', '/api/admin/drive/files', '/api/drive/files/attached-notes', '/api/drive/files/update', '/api/drive/files/move-bulk', '/api/pages/show', '/api/pages/like', '/api/pages/unlike', '/api/i/pages', '/api/i/page-likes', '/api/users/pages', '/api/pages/featured', '/api/flash/create', '/api/flash/update', '/api/flash/delete', '/api/flash/show',
		'/api/flash/like', '/api/flash/unlike', '/api/flash/featured', '/api/flash/my', '/api/flash/my-likes', '/api/flash/search', '/api/users/flashs',
		'/api/fetch-external-resources', '/api/fetch-rss',
		'/:user{@[^/]+\\.atom}', '/:user{@[^/]+\\.rss}', '/:user{@[^/]+\\.json}',
		'/users/:id', '/:acct{@[^/]*}', '/users/:user{[^/]*}/publickey',
		'/api/admin/federation/update-instance', '/api/admin/federation/refresh-remote-instance-metadata', '/api/admin/get-index-stats', '/api/admin/get-table-stats', '/api/admin/server-info', '/url', '/.well-known/*', '/.well-known/host-meta', '/.well-known/host-meta.json', '/.well-known/webfinger', '/.well-known/nodeinfo', '/nodeinfo/2.1', '/nodeinfo/2.0',
		'/users/:id/collections/featured', '/notes/:id', '/users/:id/followers', '/users/:id/following',
		'/users/:user/outbox', '/users//outbox', '/notes/:note/activity', '/notes//activity',
		'/emojis/:emoji', '/emojis/', '/api/ping', '/api/server-info', '/api/get-online-users-count', '/api/emoji', '/api/emojis', '/api/admin/emoji/list', '/api/admin/emoji/list-remote', '/api/v2/admin/emoji/list', '/api/get-avatar-decorations',
		'/api/admin/avatar-decorations/create', '/api/admin/avatar-decorations/update', '/api/admin/avatar-decorations/delete', '/api/admin/avatar-decorations/list',
		'/api/admin/ad/create', '/api/admin/ad/update', '/api/admin/ad/delete', '/api/admin/ad/list',
		'/manifest.json', '/robots.txt', '/opensearch.xml',
		'/vite/*', '/embed_vite/*', '/assets/*', '/client-assets/*', '/static-assets/*', '/tarball/*', '/favicon.ico', '/apple-touch-icon.png', '/sw.js', '/embed.js',
		'/fluent-emoji/*', '/twemoji/*', '/twemoji-badge/*',
		'/emoji/*', '/avatar/*', '/identicon/*',
		'/api/notes/favorites/create', '/api/notes/favorites/delete', '/api/notes/thread-muting/create', '/api/notes/thread-muting/delete',
		'/api/drive/folders/create', '/api/drive/folders/delete', '/api/drive/folders/find', '/api/drive/folders/show', '/api/drive/folders/update',
		'/api/notes/polls/recommendation', '/api/notes', '/api/notes/delete', '/api/notes/unrenote', '/api/notes/show', '/api/notes/create', '/api/test', '/api/reset-db', '/api/test-queue',
	]);
	for (const path of [
		'reversi/surrender', 'admin/announcements/list',
		'flash/create', 'flash/update', 'flash/delete', 'admin/ad/create', 'admin/ad/update', 'admin/ad/delete', 'admin/ad/list', 'promo/read', 'notes/translate', 'notes/polls/recommendation', 'admin/roles/show', 'admin/roles/update', 'notes/delete', 'notes/unrenote', 'notes/create', 'drive/files/update', 'drive/files/move-bulk', 'drive/files/attached-notes', 'drive/files/show', 'drive/files/find', 'drive/files/find-by-hash', 'drive/files/check-existence', 'admin/drive/show-file', 'drive', 'drive/files', 'drive/stream', 'drive/folders', 'admin/drive/files', 'drive/folders/create', 'drive/folders/delete', 'drive/folders/find', 'drive/folders/show', 'drive/folders/update']) {
		const response = await app.request(`/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
		expect(response.status).toBe(401);
		expect(await response.json()).toHaveProperty('error.code', 'CREDENTIAL_REQUIRED');
	}
	const show = await app.request('/api/notes/show', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
	expect(show.status).toBe(400);
	expect(await show.json()).toHaveProperty('error.code', 'INVALID_PARAM');
	const actor = await app.request('/users/missing', { headers: { Accept: 'application/activity+json' } });
	expect(actor.status).toBe(404);
	expect(actor.headers.get('vary')).toBe('Accept');
	expect(await (await app.request('/api/test-queue', { method: 'POST' })).text()).toBe('queue');
	expect((await createBackendHttpApp(resources, config).request('/api/test-queue', { method: 'POST' })).status).toBe(404);
	expect((await app.request('/unknown')).status).toBe(404);
	const preflight = await app.request('/api/notes/show', { method: 'OPTIONS' });
	expect(preflight.status).toBe(204);
	expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
	const invalid = await app.request('/api/notes/show', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer invalid' }, body: '{}' });
	expect(invalid.status).toBe(401);
	expect(await invalid.json()).toHaveProperty('error.code', 'AUTHENTICATION_FAILED');
	expect(invalid.headers.get('www-authenticate')).toContain('Bearer');
});

test('Note preparation failure escapes unchanged before Role construction', () => {
	const { resources, events } = fixture();
	const failure = new Error('note preparation failed');
	Object.defineProperty(resources.notePostDelete, 'start', { get() {
		throw failure;
	} });
	expect(() => createBackendHttpApp(resources, testConfig())).toThrow(failure);
	expect(events).toEqual([]);
});

test('Role authentication infrastructure failure retains the base app error response', async () => {
	const { resources, repository } = fixture();
	repository.findOne.mockRejectedValueOnce(new Error('database unavailable'));
	const response = await createBackendHttpApp(resources, testConfig()).request('/api/admin/roles/show', {
		method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer invalid' }, body: '{}',
	});
	expect(response.status).toBe(500);
	expect(await response.json()).toHaveProperty('error.code', 'INTERNAL_ERROR');
	expect(response.headers.get('cache-control')).toBe('private, max-age=0, must-revalidate');
});

test('ordinary composition exposes discovery CORS for an unknown local account', async () => {
	const { resources } = fixture();
	const response = await createBackendHttpApp(resources, testConfig()).request('/.well-known/webfinger?resource=acct:alice@example.test');
	expect(response.status).toBe(404);
	expect(response.headers.get('access-control-allow-headers')).toBe('Accept');
});

test.each(['GET', 'HEAD'])('ordinary composition passes its resource logger to discovery failures for %s', async method => {
	const { resources, repository } = fixture();
	repository.find.mockRejectedValueOnce(new Error('private Meta database diagnostic'));
	const response = await createBackendHttpApp(resources, testConfig()).request('/.well-known/webfinger?resource=alice', { method });
	expect(response.status).toBe(500);
	expect(await response.text()).toBe('');
	expect(response.headers.get('cache-control')).toBeNull();
	expect(response.headers.get('vary')).toBeNull();
	expect(response.headers.get('access-control-allow-origin')).toBe('*');
	expect(resources.logger.error).toHaveBeenCalledExactlyOnceWith('webfinger.failed', {
		classification: 'unexpected-failure', stage: 'meta-read',
	});
});

test.each(['followers', 'following'])('ordinary root exposes %s with federation gating and source OPTIONS fallback', async direction => {
	const { resources, repository } = fixture();
	repository.find.mockResolvedValue([{ federation: 'none' }]);
	const app = createBackendHttpApp(resources, testConfig());
	for (const method of ['GET', 'HEAD']) {
		const response = await app.request(`/users/missing/${direction}?cursor=a&cursor=b`, { method });
		expect(response.status).toBe(403);
		expect(response.headers.get('access-control-allow-origin')).toBe('*');
		expect(response.headers.get('cache-control')).toBeNull();
		expect(await response.text()).toBe('');
	}
	const options = await app.request(`/users/missing/${direction}`, { method: 'OPTIONS' });
	expect(options.status).toBe(404);
	expect(options.headers.get('content-type')).toBe('application/json; charset=utf-8');
	expect(options.headers.get('access-control-allow-origin')).toBeNull();
	expect(repository.findOne).not.toHaveBeenCalled();
});

test.each(['production', 'test'])('ordinary alias composition uses actual NODE_ENV=%s and stored redirect Meta', async mode => {
	const previous = process.env.NODE_ENV;
	process.env.NODE_ENV = mode;
	try {
		const { resources, repository } = fixture();
		repository.find.mockResolvedValue([{ federation: 'all', allowExternalApRedirect: false }] as never);
		repository.findOneBy.mockResolvedValue({ id: 'remote', host: 'remote.test', uri: 'http://example.test/actor' } as never);
		const app = createBackendHttpApp(resources, testConfig());
		const response = await app.request('/@alice@remote.test', { headers: { Accept: 'application/activity+json' } });
		expect(response.status).toBe(mode === 'production' ? 406 : 301);
		repository.find.mockResolvedValue([{ federation: 'all', allowExternalApRedirect: true }] as never);
		const allowed = await app.request('/@alice@remote.test', { headers: { Accept: 'application/activity+json' } });
		expect(allowed.status).toBe(301);
		expect(allowed.headers.get('location')).toBe('http://example.test/actor');
	} finally {
		if (previous === undefined) {
			delete process.env.NODE_ENV;
		} else {
			process.env.NODE_ENV = previous;
		}
	}
});

test.each(['/users/missing/outbox?since_id=&until_id=', '/notes/missing/activity'])('new publication route %s gates federation before reads', async path => {
	const { resources, repository } = fixture();
	repository.find.mockResolvedValue([{ federation: 'none' }]);
	const response = await createBackendHttpApp(resources, testConfig()).request(path);
	expect(response.status).toBe(403);
	expect(response.headers.get('access-control-allow-origin')).toBe('*');
	expect(repository.findOneBy).not.toHaveBeenCalled();
});

test('ordinary composition publishes a local Emoji object', async () => {
	const { resources, repository } = fixture();
	repository.findOneBy.mockResolvedValue({ name: 'hello', host: null, localOnly: false, type: null, publicUrl: '', originalUrl: 'https://media.test/hello.png', license: null, updatedAt: new Date('2026-11-01T00:00:00Z') } as never);
	const response = await createBackendHttpApp(resources, testConfig()).request('/emojis/hello');
	expect(response.status).toBe(200);
	expect(await response.json()).toMatchObject({ type: 'Emoji', name: ':hello:', icon: { url: 'https://media.test/hello.png' } });
});

test('ordinary composition exposes custom emoji fallback, unknown avatar and disabled identicon redirects', async () => {
	const { resources } = fixture();
	const app = createBackendHttpApp(resources, testConfig());
	for (const [path, location] of [
		['/emoji/missing.webp?fallback=0', '/static-assets/emoji-unknown.png'],
		['/avatar/@missing', '/static-assets/user-unknown.png'],
		['/identicon/seed', '/static-assets/avatar.png'],
	]) {
		const response = await app.request(path);
		expect(response.status).toBe(302);
		expect(response.headers.get('location')).toBe(location);
		expect(response.headers.get('cache-control')).toBe('public, max-age=86400');
	}
});

test('image path dispatch preserves existing Role GET/HEAD/OPTIONS and unknown route responses', async () => {
	const { resources } = fixture();
	const config = testConfig();
	const baseline = createRoleHttpApp(resources, config);
	const app = createBackendHttpApp(resources, config);
	for (const path of ['/api/admin/roles/show', '/unknown']) {
		for (const method of ['GET', 'HEAD', 'OPTIONS']) {
			const before = await baseline.request(path, { method });
			const after = await app.request(path, { method });
			expect({ status: after.status, headers: Object.fromEntries(after.headers), body: await after.text() }).toEqual({ status: before.status, headers: Object.fromEntries(before.headers), body: await before.text() });
		}
	}
});

test('ordinary composition exposes host-meta and well-known preflight without Meta reads', async () => {
	const { resources, repository } = fixture();
	const app = createBackendHttpApp(resources, testConfig());
	const hostMeta = await app.request('/.well-known/host-meta');
	expect(hostMeta.status).toBe(200);
	expect(hostMeta.headers.get('content-type')).toBe('application/xrd+xml');
	expect(await hostMeta.text()).toContain('template="http://example.test/.well-known/webfinger?resource={uri}"');
	repository.find.mockClear();
	for (const path of ['/.well-known/unknown', '/.well-known/oauth-authorization-server', '/.well-known/change-password']) {
		const response = await app.request(path, { method: 'OPTIONS' });
		expect(response.status).toBe(204);
		expect(response.headers.get('access-control-allow-origin')).toBe('*');
		expect(await response.text()).toBe('');
	}
	expect(repository.find).not.toHaveBeenCalled();
});

test('ordinary HTTP exposes public avatar decorations', async () => {
	const { resources } = fixture();
	Object.assign(resources, { avatarDecorations: { getAll: async () => [] } });
	Object.assign(resources.roleMaterials, { readRoles: async () => [] });
	const response = await createBackendHttpApp(resources, testConfig()).request('/api/get-avatar-decorations', {
		method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
	});
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual([]);
});

test('ordinary composition exposes NodeInfo discovery without chart or proxy reads', async () => {
	const { resources } = fixture();
	const response = await createBackendHttpApp(resources, testConfig()).request('/.well-known/nodeinfo');
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({ links: [
		{ rel: 'http://nodeinfo.diaspora.software/ns/schema/2.1', href: 'http://example.test/nodeinfo/2.1' },
		{ rel: 'http://nodeinfo.diaspora.software/ns/schema/2.0', href: 'http://example.test/nodeinfo/2.0' },
	] });
	expect(resources.noteCharts.read).not.toHaveBeenCalled();
});

test('personal state composition rejects unauthenticated favorite and thread mute writes', async () => {
	const { resources } = fixture();
	const app = createBackendHttpApp(resources, testConfig());
	for (const path of ['notes/favorites/create', 'notes/favorites/delete', 'notes/thread-muting/create', 'notes/thread-muting/delete']) {
		const response = await app.request(`/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
		expect(response.status).toBe(401);
		expect(await response.json()).toHaveProperty('error.code', 'CREDENTIAL_REQUIRED');
	}
});

test('ordinary composition serves packaged static assets without legacy backend resources', async () => {
	const { resources, repository } = fixture();
	const app = createBackendHttpApp(resources, testConfig());
	const response = await app.request('/static-assets/user-unknown.png');
	expect(response.status).toBe(200);
	expect(response.headers.get('content-type')).toBe('image/png');
	expect(response.headers.get('cache-control')).toBe('public, max-age=604800');
	expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
	expect(repository.find).not.toHaveBeenCalled();
});

test('normal HTTP composition mounts external RSS with the shared outbound client', async () => {
	const { resources } = fixture();
	const send = vi.spyOn(resources.outboundHttp, 'send').mockResolvedValue({ status: 200, statusText: 'OK', finalUrl: 'https://example.test/feed', header: () => null, json: async () => ({}), text: async () => '<rss version="2.0"><channel><title>Composed feed</title></channel></rss>' });
	const app = createBackendHttpApp(resources, testConfig());
	const response = await app.request('/api/fetch-rss?url=https%3A%2F%2Fexample.test%2Ffeed');
	expect(response.status).toBe(200);
	expect(response.headers.get('cache-control')).toBe('public, max-age=180');
	expect(await response.json()).toMatchObject({ title: 'Composed feed', items: [] });
	expect(send).toHaveBeenCalledTimes(1);
	const denied = await app.request('/api/fetch-external-resources', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
	expect(await denied.json()).toMatchObject({ error: { code: 'ACCESS_DENIED' } });
});

test('mounts healthz on the ordinary composed HTTP app', async () => {
	const { resources } = fixture();
	Object.assign(resources, { health: async () => true });
	const response = await createBackendHttpApp(resources, testConfig()).request('/healthz/');
	expect(response.status).toBe(200);
	expect(response.headers.get('Cache-Control')).toBe('no-store');
	expect(await response.text()).toBe('');
});

test.each([
	['https://example.test', undefined, 'max-age=15552000; preload'],
	['https://example.test', true, null],
	['http://example.test', false, null],
] as const)('ordinary HTTP applies HSTS for %s / disableHsts=%s', async (url, disableHsts, expected) => {
	const { resources } = fixture();
	Object.assign(resources, { health: async () => true });
	const app = createBackendHttpApp(resources, { ...testConfig(), url, disableHsts });
	for (const path of ['/healthz', '/.well-known/host-meta', '/unknown']) {
		const response = await app.request(path);
		expect(response.headers.get('strict-transport-security')).toBe(expected);
	}
});

test('ordinary HTTP applies external AP redirect filtering beyond the AP alias route', async () => {
	const { resources, repository } = fixture();
	repository.find.mockResolvedValue([{ federation: 'all', allowExternalApRedirect: false }] as never);
	repository.findOneBy.mockResolvedValue({ id: 'remote', host: 'remote.test', uri: 'https://remote.test/actor' } as never);
	const extra = new Hono().get('/test-redirect', c => c.redirect('https://remote.test/image', 302));
	const app = createBackendHttpApp(resources, testConfig(), extra);
	for (const path of ['/users/remote', '/test-redirect', '/identicon/seed']) {
		const response = await app.request(path, { headers: { Accept: 'application/activity+json' } });
		expect(response.status).toBe(406);
		expect(response.headers.get('location')).toBeNull();
		expect(response.headers.get('link')).toContain('rel="canonical"');
		expect(await response.text()).toContain('Refusing to relay remote ActivityPub object lookup.');
	}
	repository.find.mockResolvedValue([{ federation: 'all', allowExternalApRedirect: true }] as never);
	const allowed = await app.request('/test-redirect', { headers: { Accept: 'application/activity+json' } });
	expect(allowed.status).toBe(302);
	expect(allowed.headers.get('location')).toBe('https://remote.test/image');
});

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
		await Promise.all([closeHttp(server), source.close()]);
	}
});

test('flush failure returns a correlation ID matching the ordinary resource logger', async () => {
	const { resources } = fixture();
	const app = createBackendHttpApp(resources, testConfig());
	const response = await app.request('/flush', { headers: { Origin: 'null' } });
	const body = await response.text();
	const id = body.match(/ERROR ID: ([a-f0-9-]{36})/)?.[1];
	expect(response.status).toBe(500);
	expect(id).toMatch(/^[a-f0-9-]{36}$/);
	expect(resources.logger.error).toHaveBeenCalledExactlyOnceWith('client.browser-control-failed', { error: expect.any(TypeError), id });
	expect(response.headers.get('set-cookie')).toBeNull();
	expect(body).not.toContain('Invalid URL');
	const unaffected = await app.request('/api/roles/show', { method: 'POST', body: '{}' });
	expect(unaffected.headers.get('content-type')).toMatch(/^application\/json/);
});
