/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createTestDatabase } from '../helpers/database.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { createLogger } from '../../src/platform/logger.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
const logger = createLogger('health-test', () => {});
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
});
afterAll(async () => {
 await database?.close(); 
});

test.each(['none', 'database', 'redis', 'publisher', 'subscriber', 'timelinesRedis', 'reactionsRedis', 'not-ready'])('checks actual owned connections over HTTP (%s)', async target => {
	const name = `health-${randomUUID()}`;
	const control = new Redis({ ...database.config.redis, port: Number(process.env.BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT ?? 56380) });
	await control.acl('SETUSER', name, 'on', '>health-test-only', '~*', '&*', '+@all');
	const resources = await connectResources({
		...database.config,
		redisForPubsub: { ...database.config.redisForPubsub, port: control.options.port, username: name, password: 'health-test-only', connectionName: name },
		redisForTimelines: { ...database.config.redis, db: 4 },
		redisForReactions: { ...database.config.redis, db: 5 },
	}, logger);
	let ready = true;
	const app = createBackendHttpApp(resources, database.config, undefined, () => ready);
	try {
		expect((await app.request('/healthz/')).status).toBe(200);
		if (target === 'database') {
await resources.dataSource.destroy();
} else if (target === 'not-ready') {
ready = false;
} else if (target === 'publisher' || target === 'subscriber') {
			// Disable new authentication before cutting only one side; the live other
			// side remains connected, so base Redis cannot mask either failure.
			await control.acl('SETUSER', name, 'off');
			const clients = String(await control.client('LIST')).trim().split('\n');
			const client = clients.find(line => line.includes(`name=${name} `) && (target === 'subscriber' ? line.includes('flags=P ') : line.includes('flags=N ')));
			expect(client).toBeDefined();
			await control.client('KILL', 'ID', client!.match(/^id=(\d+)/)![1]);
		} else if (target !== 'none') {
			resources[target as 'redis' | 'timelinesRedis' | 'reactionsRedis'].disconnect();
		}
		const response = await app.request('/healthz/');
		expect(response.status).toBe(target === 'none' ? 200 : 503);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(await response.text()).toBe('');
		if (['publisher', 'subscriber', 'timelinesRedis', 'reactionsRedis'].includes(target)) {
expect(await resources.redis.ping()).toBe('PONG');
}
	} finally {
		await resources.close();
		await control.acl('DELUSER', name);
		control.disconnect();
	}
});

test.each([undefined, 'sqlLike', 'meilisearch'] as const)('probes Meilisearch only when provider is selected (%s)', async provider => {
	for (const port of [Number(process.env.BACKEND_NEXT_TEST_MEILI_PORT ?? 57779), 1]) {
		const config = { ...database.config, fulltextSearch: provider ? { provider } : undefined, meilisearch: { host: '127.0.0.1', port, apiKey: 'private-health-marker', index: `health-${randomUUID()}`, scope: 'local' as const } };
		const resources = await connectResources(config, logger);
		try {
			const response = await createBackendHttpApp(resources, config).request('/healthz/');
			expect(response.status).toBe(provider === 'meilisearch' && port === 1 ? 503 : 200);
			expect(response.headers.get('cache-control')).toBe('no-store');
			expect(await response.text()).toBe('');
		} finally {
			await resources.close();
		}
	}
});
