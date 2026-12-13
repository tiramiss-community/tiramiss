/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ipaddr from 'ipaddr.js';
import { load, dump } from 'js-yaml';
import { afterEach, expect, test } from 'vitest';
import { loadConfig } from '../../src/config/load-config.js';
import { upstreamRelease } from '../../src/config/upstream-release.js';
const dirs: string[] = [];
afterEach(async () => {
	await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function configFrom(source: object) {
	const dir = await mkdtemp(join(tmpdir(), 'backend-config-'));
	dirs.push(dir);
	const file = join(dir, 'test.yml');
	await writeFile(file, dump(source));
	return file;
}

async function config(extra = '') {
	return configFrom({
		...(load(`url: https://example.test
port: 3000
db: {host: localhost, port: 5432}
redis: {host: localhost, port: 6379, pass: secret}
`) as object),
		...(load(extra) as object),
	});
}

test('loads existing YAML names, environment fallbacks and Redis normalization', async () => {
	const value = await loadConfig({
		configFile: await config('unknownExistingFeature: true'),
		env: { DATABASE_DB: 'test', DATABASE_USER: 'tester', DATABASE_PASSWORD: '' },
	});
	expect(value.database.database).toBe('test');
	expect(value.database.password).toBe('');
	expect(value.redis.password).toBe('secret');
	expect(value.redis.keyPrefix).toBe('example.test:');
	expect(value.processes.workerCount).toBe(1);
});
test.each(['port: 0', 'backendNext: {workerCount: 0}', 'backendNext: {shutdownTimeoutMs: -1}', 'url: not-a-url'])(
	'rejects invalid runtime settings: %s',
	async (extra) => {
		await expect(
			loadConfig({ configFile: await config(extra), env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' } }),
		).rejects.toThrow();
	},
);
test('accepts Unix socket without TCP port and preserves separate Redis settings', async () => {
	const file = await config(`socket: /tmp/backend.sock
port: null
redisForJobQueue: {host: queue, port: 6380, db: 3, prefix: queue-prefix}
backendNext: {workerCount: 2}`);
	const value = await loadConfig({ configFile: file, env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' } });
	expect(value.http.socket).toBe('/tmp/backend.sock');
	expect(value.redisForJobQueue.host).toBe('queue');
	expect(value.redisForJobQueue.db).toBe(3);
	expect(value.redisForJobQueue.prefix).toBe('queue-prefix');
	expect(value.processes.workerCount).toBe(2);
});

test('loads bounded role material cache defaults and overrides', async () => {
	const env = { DATABASE_DB: 'test', DATABASE_USER: 'tester' };
	const defaults = await loadConfig({ configFile: await config('{}'), env });
	expect(defaults.roleCache).toEqual({ rolesTtlMs: 30000, assignmentsTtlMs: 30000, assignmentsMaxEntries: 10000 });
	const configured = await loadConfig({ configFile: await config('backendNext: {roleCache: {rolesTtlMs: 500, assignmentsTtlMs: 1000, assignmentsMaxEntries: 5}}'), env });
	expect(configured.roleCache).toEqual({ rolesTtlMs: 500, assignmentsTtlMs: 1000, assignmentsMaxEntries: 5 });
});

test.each(['rolesTtlMs: 0', 'assignmentsTtlMs: -1', 'assignmentsMaxEntries: 0', 'rolesTtlMs: .inf', 'assignmentsMaxEntries: 1.5'])(
	'rejects invalid material cache settings: %s', async setting => {
		await expect(loadConfig({
			configFile: await config(`backendNext: {roleCache: {${setting}}}`),
			env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' },
		})).rejects.toThrow();
	},
);

test.each(['aid', 'aidx', 'meid', 'meidg', 'ulid', 'objectid', 'AIDX'])('accepts upstream id method %s', async id => {
	const value = await loadConfig({ configFile: await config(`id: ${id}`), env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' } });
	expect(value.id).toBe(id.toLowerCase());
});
test('rejects unknown ID methods at startup', async () => {
	await expect(loadConfig({ configFile: await config('id: unknown'), env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' } })).rejects.toThrow();
});

test('loads the upstream byte limit used for effective file-size policy', async () => {
	const env = { DATABASE_DB: 'test', DATABASE_USER: 'tester' };
	const configured = await loadConfig({ configFile: await config('maxFileSize: 12583936'), env });
	expect(configured.maxFileSize).toBe(12583936);
	const defaults = await loadConfig({ configFile: await config('maxFileSize: null'), env });
	expect(defaults.maxFileSize).toBeUndefined();
});
test('preserves dedicated reaction Redis and media settings used for existing note attachments', async () => {
	const value = await loadConfig({ configFile: await config(`mediaProxy: https://media.test/
videoThumbnailGenerator: https://video.test/
redisForReactions: {host: reactions, port: 6381, db: 5, prefix: reaction-prefix}`), env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' } });
	expect(value.redisForReactions).toMatchObject({ host: 'reactions', port: 6381, db: 5, keyPrefix: 'reaction-prefix:' });
	expect(value.noteMedia).toEqual({ mediaProxy: 'https://media.test', externalMediaProxyEnabled: true, videoThumbnailGenerator: 'https://video.test' });
});

const outboundCases = JSON.parse(readFileSync(new URL('../../../../docs/superpowers/compatibility/outbound-http/unit-cases.json', import.meta.url), 'utf8')) as {
	inputs: { configs: { name: string; yaml: string; env?: Record<string, string> }[]; invalidNetworks: string[][] };
	cases: { fn: string; name?: string; expected: Record<string, unknown> }[];
};
const outboundDifferences = JSON.parse(readFileSync(new URL('../../../../docs/superpowers/compatibility/outbound-http/intentional-differences.json', import.meta.url), 'utf8')) as { id: string; newImplementationVerified: boolean }[];
const requiredOnly = { port: 3000, db: { host: 'localhost', port: 5432 }, redis: { host: 'localhost', port: 6379 } };

test('pins the upstream version to the same commit as the copied upstream definitions', () => {
	const sync = JSON.parse(readFileSync(new URL('../../../backend-upstream/upstream-sync.json', import.meta.url), 'utf8')) as { commit: string };

	expect(upstreamRelease.commit).toBe(sync.commit);
});

test('timeline Redis falls back to base and keeps existing channel cache defaults and zero', async () => {
	const env = { DATABASE_DB: 'test', DATABASE_USER: 'tester' };
	const defaults = await loadConfig({ configFile: await config('{}'), env });
	expect(defaults.redisForTimelines).toEqual(defaults.redis);
	expect(defaults.perChannelMaxNoteCacheCount).toBe(1000);
	const separate = await loadConfig({ configFile: await config('redisForTimelines: {host: timelines, port: 6382, db: 6, prefix: tl}\nperChannelMaxNoteCacheCount: 0'), env });
	expect(separate.redisForTimelines).toMatchObject({ host: 'timelines', port: 6382, db: 6, keyPrefix: 'tl:' });
	expect(separate.perChannelMaxNoteCacheCount).toBe(0);
});

test.each(outboundCases.cases.filter(c => c.fn === 'config'))('builds the upstream User-Agent and outbound keys: $name', async c => {
	const input = outboundCases.inputs.configs.find(entry => entry.name === c.name)!;
	const value = await loadConfig({
		configFile: await configFrom({ ...requiredOnly, ...(load(input.yaml) as object) }),
		env: { DATABASE_DB: 'test', DATABASE_USER: 'tester', ...input.env },
	});
	const { userAgent, ...keys } = c.expected;

	expect(value.userAgent).toBe(userAgent);
	// 本家は null をそのまま持つが、使う側はどれも `??` で扱うため undefined と区別されない。
	expect(value.outboundHttp).toEqual(Object.fromEntries(Object.entries(keys).map(([key, entry]) => [key, entry ?? undefined])));
});

test.each(outboundCases.inputs.invalidNetworks.map(networks => ({ networks })))('rejects invalid allowedPrivateNetworks at startup (approved difference H1): $networks', async ({ networks }) => {
	const index = networks.findIndex(network => !ipaddr.isValidCIDR(network));

	await expect(loadConfig({
		configFile: await config(dump({ allowedPrivateNetworks: networks })),
		env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' },
	})).rejects.toMatchObject({ code: 'INVALID_CONFIG', details: { field: 'allowedPrivateNetworks', index } });
	expect(outboundDifferences.find(entry => entry.id === 'H1')?.newImplementationVerified).toBe(true);
});

test.each(['proxy: 1', 'proxyBypassHosts: api.deepl.com', 'proxyBypassHosts: [1]', 'allowedPrivateNetworks: 10.0.0.0/8', 'outgoingAddress: 1', 'deliverJobConcurrency: \'300\'', 'deliverJobPerSec: \'128\'', 'deliverJobMaxAttempts: true'])(
	'rejects outbound keys of the wrong type: %s', async setting => {
		await expect(loadConfig({
			configFile: await config(setting),
			env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' },
		})).rejects.toMatchObject({ code: 'INVALID_CONFIG', details: { field: setting.split(':')[0] } });
	},
);

test('loads source search provider, port and scope without selecting Meili by configuration alone', async () => {
	const env = { DATABASE_DB: 'test', DATABASE_USER: 'tester' };
	const keys = 'meilisearch: {host: localhost, port: \'7700\', apiKey: secret, index: misskey, scope: [remote.test]}';
	expect((await loadConfig({ configFile: await config(keys), env })).fulltextSearch).toBeUndefined();
	const value = await loadConfig({ configFile: await config(`fulltextSearch: {provider: meilisearch}\n${keys}`), env });
	expect(value.fulltextSearch).toEqual({ provider: 'meilisearch' });
	expect(value.meilisearch).toEqual({ host: 'localhost', port: '7700', apiKey: 'secret', index: 'misskey', scope: ['remote.test'], ssl: undefined });
	await expect(loadConfig({ configFile: await config('fulltextSearch: {provider: meilisearch}'), env })).rejects.toMatchObject({ code: 'INVALID_CONFIG', details: { field: 'meilisearch' } });
});

test('accepts example YAML numeric Meili port, empty API key/index, and default local scope', async () => {
	const value = await loadConfig({ configFile: await config('fulltextSearch: {provider: meilisearch}\nmeilisearch: {host: localhost, port: 7700, apiKey: \'\', index: \'\'}'), env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' } });
	expect(value.meilisearch).toEqual({ host: 'localhost', port: 7700, apiKey: '', index: '', scope: undefined, ssl: undefined });
});
test.each(['fulltextSearch: {provider: meilisearch}\nmeilisearch: {host: localhost, port: 7700, apiKey: secret, index: test, scope: invalid}', 'fulltextSearch: {provider: meilisearch}\nmeilisearch: {host: localhost, port: 7700, apiKey: secret, index: test, ssl: yes}'])('rejects invalid search configuration without serializing credentials: %s', async setting => {
	await expect(loadConfig({ configFile: await config(setting), env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' } })).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
});

test.each([undefined, 'sqlLike', 'sqlPgroonga', 'unknownFutureProvider'])('inactive provider %s ignores malformed unused Meili configuration', async provider => {
	const value = await loadConfig({ configFile: await configFrom({ url: 'https://example.test', ...requiredOnly, fulltextSearch: provider ? { provider } : undefined, meilisearch: 'unused-invalid-block' }), env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' } });
	expect(value.fulltextSearch?.provider).toBe(provider);
	expect(value.meilisearch).toBeUndefined();
});

// Treating the normal local proxy as external changes published actor URLs.
test.each([
	{ setting: '', proxy: 'https://local.test:8443/proxy', enabled: false },
	{ setting: 'mediaProxy: https://local.test:8443/proxy/', proxy: 'https://local.test:8443/proxy', enabled: false },
	{ setting: 'mediaProxy: https://media.test/', proxy: 'https://media.test', enabled: true },
])('normalizes effective actor proxy configuration: $setting', async ({ setting, proxy, enabled }) => {
	const value = await loadConfig({ configFile: await config(`url: https://local.test:8443/path\n${setting}`), env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' } });
	expect(value.url).toBe('https://local.test:8443');
	expect(value.noteMedia).toMatchObject({ mediaProxy: proxy, externalMediaProxyEnabled: enabled });
});

test.each([false, true, 1, 'loopback', ['127.0.0.1/32', '10.0.0.0/8']])('preserves configured trustProxy: %j', async trustProxy => {
	const value = await loadConfig({ configFile: await configFrom({ url: 'https://example.test', port: 3000, db: { host: 'localhost', port: 5432, db: 'test', user: 'test' }, redis: { host: 'localhost', port: 6379 }, trustProxy }) });
	expect(value.trustProxy).toEqual(trustProxy);
});

test('preserves the optional source IP rate-limit switch and rejects non-boolean input', async () => {
	expect((await loadConfig({ configFile: await config('{}'), env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' } })).enableIpRateLimit).toBeUndefined();
	for (const enabled of [true, false]) {
		expect((await loadConfig({ configFile: await config(`enableIpRateLimit: ${enabled}`), env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' } })).enableIpRateLimit).toBe(enabled);
	}
	await expect(loadConfig({ configFile: await config('enableIpRateLimit: wrong'), env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' } })).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
});

 test.each([undefined, 0, -1, 123])('daily cleanup antenna threshold keeps upstream default/disable semantics: %s', async threshold => {
  const file = await configFrom({ url: 'https://example.test', port: 3000, db: { host: 'localhost', port: 5432 }, redis: { host: 'localhost', port: 6379 }, deactivateAntennaThreshold: threshold });
  const loaded = await loadConfig({ configFile: file, env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' } });
  expect(loaded.deactivateAntennaThreshold).toBe(threshold ?? 7 * 86400000);
 });

test('loads explicit logging levels and domain settings for normal runtime consumers', async () => {
 const value = await loadConfig({ configFile: await config('logging: { level: warn, domains: { worker: off, "worker.delivery": debug } }'), env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' } });
 expect(value.logging).toEqual({ level: 'warn', domains: { worker: 'off', 'worker.delivery': 'debug' } });
});

test.each([true, false])('preserves disableHsts=%s from upstream YAML', async disableHsts => {
	const value = await loadConfig({ configFile: await config(`disableHsts: ${disableHsts}`), env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' } });
	expect(value).toHaveProperty('disableHsts', disableHsts);
});

test.each(['runtime.pid', '/tmp/backend-next.pid', ''])('preserves the pidFile path: %s', async pidFile => {
	const value = await loadConfig({ configFile: await configFrom({ ...requiredOnly, url: 'http://example.test', pidFile }), env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' } });
	expect(value).toHaveProperty('pidFile', pidFile);
});

test.each([true, 123, { invalid: true }])('rejects non-string pidFile settings: %s', async pidFile => {
	await expect(loadConfig({ configFile: await configFrom({ ...requiredOnly, url: 'http://example.test', pidFile }), env: { DATABASE_DB: 'test', DATABASE_USER: 'tester' } })).rejects.toMatchObject({ code: 'INVALID_CONFIG', details: { field: 'pidFile' } });
});

test.each([true, false])('preserves db.disableCache=%s for runtime query caching', async disableCache => {
	const file = await configFrom({ url: 'https://example.test', port: 3000, db: { host: 'localhost', port: 5432, db: 'test', user: 'tester', disableCache }, redis: { host: 'localhost', port: 6379 } });
	expect((await loadConfig({ configFile: file })).database.disableCache).toBe(disableCache);
});

test('loads the top-level SMTP proxy independently from the outbound HTTP proxy', async () => {
	const env = { DATABASE_DB: 'test', DATABASE_USER: 'tester' };
	const file = await config('proxySmtp: http://mail-proxy.test:8080\nproxy: http://web-proxy.test:8080');
	const value = await loadConfig({ configFile: file, env });
	expect(value.proxySmtp).toBe('http://mail-proxy.test:8080');
	expect(value.outboundHttp.proxy).toBe('http://web-proxy.test:8080');
	expect((await loadConfig({ configFile: await config('{}'), env })).proxySmtp).toBeUndefined();
});
