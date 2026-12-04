/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { serve } from '@hono/node-server';
import { MiDriveFile, MiInstance, MiNote, MiNoteReaction, MiUser } from 'backend-upstream/entities';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { noteChartSchemas } from '../../src/platform/database/chart/schema.js';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createTestLogger } from '../helpers/logger.js';
import { createTestDatabase } from '../helpers/database.js';
import { pinnedPublicStats } from '../helpers/pinned-public-stats.js';
import { createPinnedDiagnosticSource } from '../helpers/pinned-database-diagnostics.js';
import type { RuntimeConfig } from '../../src/config/types.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
const logger = createTestLogger('public-stats', () => {});
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
});
afterAll(async () => {
	await database?.close();
});
afterEach(() => {
	vi.restoreAllMocks(); vi.unstubAllEnvs();
});

async function start(config: RuntimeConfig) {
	const resources = await connectResources(config, logger);
	const app = createBackendHttpApp(resources, config);
	let url = '';
	let server: ReturnType<typeof serve> | undefined;
	try {
		await new Promise<void>((resolve, reject) => {
			server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, address => {
				url = `http://127.0.0.1:${address.port}`; resolve();
			});
			server.once('error', reject);
		});
	} catch (error) {
		await resources.close(); throw error;
	}
	return {
		resources,
		request: (method = 'POST', body: unknown = {}) => fetch(url + '/api/stats', { method, ...(method === 'POST' ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10000) }),
		async close() {
			try {
				if (server && 'closeAllConnections' in server) {
					server.closeAllConnections();
				}
				if (server) {
					await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
				}
			} finally {
				try {
					await drainHttpAppWork(app);
				} finally {
					await resources.close();
				}
			}
		},
	};
}

async function reset(source: ReturnType<typeof createDataSource>) {
	await source.getRepository(MiDriveFile).deleteAll();
	await source.getRepository(MiNoteReaction).deleteAll();
	await source.getRepository(MiNote).deleteAll();
	await source.getRepository(MiUser).deleteAll();
	await source.getRepository(MiInstance).deleteAll();
	for (const series of ['notes', 'users'] as const) {
		for (const span of ['hour', 'day'] as const) {
			await source.getRepository(noteChartSchemas[series][span]).clear();
		}
	}
}

async function seed(source: ReturnType<typeof createDataSource>) {
	await source.getRepository(MiUser).insert({ id: 'statsreader', username: 'reader', usernameLower: 'reader', token: 'statsreader00001' });
	await source.getRepository(MiNote).insert({ id: 'statsnote', userId: 'statsreader', text: 'fixture', visibility: 'public' });
	await source.getRepository(MiNoteReaction).insert({ id: 'statsreaction', userId: 'statsreader', noteId: 'statsnote', reaction: 'like' });
	await source.getRepository(MiInstance).insert({ id: 'statsinstance', firstRetrievedAt: new Date(), host: 'stats.test' });
	await source.getRepository(MiDriveFile).insert([
		{ id: 'statslocalfile', userId: 'statsreader', userHost: null, md5: 'local', name: 'local', type: 'text/plain', size: 1234, storedInternal: false, url: 'https://files.test/local' },
		{ id: 'statsremotefile', userId: null, userHost: 'remote.test', md5: 'remote', name: 'remote', type: 'text/plain', size: 5678, storedInternal: false, url: 'https://files.test/remote' },
	]);
}

function expected(notesLocal = 0, notesRemote = 0, usersLocal = 0, usersRemote = 0, reactionsCount = 0, instances = 0) {
	return { notesCount: notesLocal + notesRemote, originalNotesCount: notesLocal, usersCount: usersLocal + usersRemote, originalUsersCount: usersLocal, reactionsCount, instances, driveUsageLocal: 0, driveUsageRemote: 0 };
}

async function snapshot(source: ReturnType<typeof createDataSource>) {
	const tables = ['user', 'note', 'note_reaction', 'instance', 'drive_file', '__chart__notes', '__chart__users', '__chart_day__notes', '__chart_day__users', 'migrations'];
	return Promise.all(tables.map(table => source.query(`SELECT * FROM "${table}" ORDER BY id`)));
}

test('normal HTTP uses hour charts rather than current rows, preserves empty/history values, auth and storage', async () => {
	const running = await start(database.config);
	const source = running.resources.dataSource;
	try {
		await reset(source);
		expect(await (await running.request()).json()).toEqual(expected());
		await seed(source);
		const now = Date.now(), hour = Math.floor(now / 3600000) * 3600;
		for (const [series, local, remote] of [['notes', 29, 17], ['users', 9, 4]] as const) {
			await source.getRepository(noteChartSchemas[series].hour).insert({ date: hour - 7200, ___local_total: local, ___remote_total: remote });
			await source.getRepository(noteChartSchemas[series].day).insert({ date: Math.floor(now / 86400000) * 86400, ___local_total: 999, ___remote_total: 999 });
		}
		const before = await snapshot(source);
		const post = await running.request();
		expect(post.status).toBe(200);
		expect(await post.json()).toEqual(expected(29, 17, 9, 4, 1, 1));
		expect(post.headers.get('Cache-Control')).toBe('private, max-age=0, must-revalidate');
		const get = await running.request('GET');
		expect(get.status).toBe(405);
		expect(await get.text()).toBe('');
		expect(get.headers.get('Cache-Control')).toBe('private, max-age=0, must-revalidate');
		expect((await running.request('POST', { i: 'bad' })).status).toBe(401);
		const signed = await running.request('POST', { i: 'statsreader00001' });
		expect(signed.status).toBe(200);
		expect(await signed.json()).toEqual(expected(29, 17, 9, 4, 1, 1));
		expect(await snapshot(source)).toEqual(before);
		await source.getRepository(noteChartSchemas.notes.hour).insert({ date: hour, ___local_total: 41, ___remote_total: 6 });
		expect(await (await running.request()).json()).toEqual(expected(41, 6, 9, 4, 1, 1));
		await source.query('ALTER TABLE __chart__notes RENAME TO stats_hidden_notes');
		try {
			const response = await running.request();
			expect(response.status).toBe(500);
			expect(await response.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
		} finally {
			await source.query('ALTER TABLE stats_hidden_notes RENAME TO __chart__notes');
		}
	} finally {
		await running.close();
	}
});

test('normal production stats and pinned endpoint share cached count, one-hour TTL, expiry, Redis/SQL failure and release behavior', async () => {
	vi.stubEnv('NODE_ENV', 'production');
	const connectionName = `stats-query-${database.config.database.database}`;
	const config = { ...database.config, redis: { ...database.config.redis, connectionName } };
	const running = await start(config);
	const source = running.resources.dataSource;
	const redis = new Redis({ ...config.redis, keyPrefix: '', connectionName: 'stats-observer' });
	const pinnedConfig = { ...config, redis: { ...config.redis, prefix: `${config.redis.prefix}-pinned`, connectionName: `${connectionName}-pinned` } };
	const pinned = createPinnedDiagnosticSource(pinnedConfig, { environment: 'production', disableCache: false, sink: { info() {}, warn() {}, error() {} } });
	const keys = () => redis.keys(`${config.redis.prefix}*:query:*`);
	const readPinned = () => pinnedPublicStats({
		notesChart: { getChart: () => running.resources.noteCharts.read('notes', 'hour', 1, null, null) },
		usersChart: { getChart: () => running.resources.noteCharts.read('users', 'hour', 1, null, null) },
		noteReactionsRepository: pinned.getRepository(MiNoteReaction), instancesRepository: pinned.getRepository(MiInstance),
	});
	try {
		await pinned.initialize();
		await reset(source);
		expect(await (await running.request()).json()).toEqual(await readPinned());
		expect(await keys()).toHaveLength(4);
		for (const key of await keys()) {
			expect(await redis.pttl(key)).toBeGreaterThan(3500000);
		}
		await seed(source);
		expect(await (await running.request()).json()).toEqual(expected());
		expect(await readPinned()).toEqual(expected());
		const hour = Math.floor(Date.now() / 3600000) * 3600;
		await source.getRepository(noteChartSchemas.notes.hour).insert({ date: hour, ___local_total: 33, ___remote_total: 12 });
		expect(await (await running.request()).json()).toEqual(expected(33, 12));
		expect(await readPinned()).toEqual(expected(33, 12));
		expect(await source.getRepository(MiNoteReaction).count()).toBe(1);
		expect(await source.getRepository(MiInstance).count()).toBe(1);
		// Force the existing Redis entries to expire without waiting a wall-clock hour.
		for (const key of await keys()) {
			await redis.pexpire(key, 1);
		}
		await vi.waitFor(async () => expect(await keys()).toHaveLength(0));
		expect(await (await running.request()).json()).toEqual(expected(33, 12, 0, 0, 1, 1));
		expect(await readPinned()).toEqual(expected(33, 12, 0, 0, 1, 1));
		const before = await snapshot(source);
		// A live Redis error must fail the endpoint rather than fall back to the database.
		for (const key of await keys()) {
			await redis.del(key); await redis.lpush(key, 'wrong-type');
		}
		expect((await running.request()).status).toBe(500);
		await expect(readPinned()).rejects.toThrow('WRONGTYPE');
		const invalidKeys = await keys();
		await redis.del(...invalidKeys);
		await source.query('ALTER TABLE note_reaction RENAME TO stats_hidden_reactions');
		try {
			expect((await running.request()).status).toBe(500);
			await expect(readPinned()).rejects.toThrow();
		} finally {
			await source.query('ALTER TABLE stats_hidden_reactions RENAME TO note_reaction');
		}
		expect(await snapshot(source)).toEqual(before);
		expect((await running.request()).status).toBe(200);
	} finally {
		try {
			if (pinned.isInitialized) {
				await pinned.destroy();
			}
		} finally {
			try {
				await running.close();
			} finally {
				const clients = await redis.client('LIST') as string;
				expect(clients).not.toContain(`name=${connectionName} `);
				expect(clients).not.toContain(`name=${connectionName}-pinned `);
				const remaining = await keys();
				if (remaining.length) {
					await redis.del(...remaining);
				}
				await redis.quit();
			}
		}
	}
});

test.each([['production', true], ['test', false]] as const)('normal stats bypasses query cache for %s disableCache=%s', async (environment, disableCache) => {
	vi.stubEnv('NODE_ENV', environment);
	const running = await start({ ...database.config, database: { ...database.config.database, disableCache } });
	try {
		await reset(running.resources.dataSource);
		expect(running.resources.dataSource.options.cache).toBe(false);
		expect(await (await running.request()).json()).toEqual(expected());
		await seed(running.resources.dataSource);
		expect(await (await running.request()).json()).toEqual(expected(0, 0, 0, 0, 1, 1));
	} finally {
		await running.close();
	}
});

test('cache connected before failed initialization is released together with its database pools', async () => {
	vi.stubEnv('NODE_ENV', 'production');
	const connectionName = `stats-init-${database.config.database.database}`;
	const source = createDataSource({ ...database.config.database, extra: { ...database.config.database.extra, application_name: connectionName } }, 30000, logger, { ...database.config.redis, connectionName });
	const observer = await createDataSource(database.config.database).initialize();
	const cache = source.queryResultCache!;
	const connect = cache.connect.bind(cache);
	vi.spyOn(cache, 'connect').mockImplementation(async () => {
		await connect(); throw new Error('injected after cache connect');
	});
	const redis = new Redis({ ...database.config.redis, keyPrefix: '' });
	try {
		await expect(source.initialize()).rejects.toThrow('injected after cache connect');
		expect(source.isInitialized).toBe(false);
		expect(await observer.query('SELECT application_name FROM pg_stat_activity WHERE application_name = $1', [connectionName])).toEqual([]);
		expect(await redis.client('LIST')).not.toContain(`name=${connectionName} `);
	} finally {
		try {
			await observer.destroy();
		} finally {
			await redis.quit();
		}
	}
});

test('query cache destroy cancels a reconnect timer after its socket already closed', async () => {
	vi.stubEnv('NODE_ENV', 'production');
	const connectionName = `stats-reconnecting-${database.config.database.database}`;
	const source = createDataSource(database.config.database, 30000, logger, { ...database.config.redis, connectionName, retryStrategy: () => 15000 });
	const observer = new Redis({ ...database.config.redis, keyPrefix: '' });
	let cacheClient: Redis | undefined;
	let stopping: Promise<void> | undefined;
	let deadline: ReturnType<typeof setTimeout> | undefined;
	try {
		await source.initialize();
		// TypeORM exposes no public cache-client handle; inspect this fixed-version adapter boundary.
		cacheClient = (source.queryResultCache as unknown as { client: Redis }).client;
		await cacheClient.ping();
		const reconnecting = new Promise<void>(resolve => cacheClient!.once('reconnecting', () => resolve()));
		await observer.client('KILL', 'ID', String(await cacheClient.client('ID')));
		await reconnecting;
		expect(cacheClient.status).toBe('reconnecting');
		const ended = vi.fn();
		cacheClient.on('end', ended);
		const endListeners = cacheClient.listenerCount('end');
		stopping = source.destroy();
		const finished = await Promise.race([stopping.then(() => true), new Promise<boolean>(resolve => {
			deadline = setTimeout(() => resolve(false), 2000);
		})]);
		expect(finished).toBe(true);
		expect(source.isInitialized).toBe(false);
		expect(ended).not.toHaveBeenCalled();
		expect(cacheClient.listenerCount('end')).toBe(endListeners);
		expect((cacheClient as unknown as { reconnectTimeout: unknown }).reconnectTimeout).toBeNull();
		expect(await observer.client('LIST')).not.toContain(`name=${connectionName} `);
	} finally {
		clearTimeout(deadline);
		try {
			// Before destroy takes ownership, failed setup/assertions must still close PG.
			if (!stopping && source.isInitialized) {
				await source.destroy();
			}
		} finally {
			cacheClient?.disconnect();
			await observer.quit();
		}
	}
});
