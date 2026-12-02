/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import vm from 'node:vm';
import ts from 'typescript';
import { Redis } from 'ioredis';
import { createDataSource } from '../../../built/platform/database/data-source.js';
import { createPushRegistrationStore } from '../../../built/platform/database/push-registration.js';
import { createPushSubscriptionCache } from '../../../built/platform/push-subscription-cache.js';
import source from '../../../../../docs/superpowers/compatibility/push-registration/cache-source.json' with { type: 'json' };
let now = 0;
let cache, database, redis;
process.on('message', async message => {
	try {
		let result;
		if (message.operation === 'open') {
			database = createDataSource(message.config.database);
			await database.initialize();
			redis = new Redis({ ...message.config.redis, lazyConnect: true });
			await redis.connect();
			const read = userId => createPushRegistrationStore(database.manager).findAll({ userId });
			if (message.mode === 'source') {
				const Cache = vm.runInNewContext(ts.transpile(`(function() { ${source.classes} return RedisKVCache; })()`, { target: ts.ScriptTarget.ES2022 }), { Date: { now: () => now }, setInterval, clearInterval });
				cache = new Cache(redis, 'userSwSubscriptions', { lifetime: 3600000, memoryCacheLifetime: 180000, fetcher: read, toRedisConverter: JSON.stringify, fromRedisConverter: JSON.parse });
			} else {
				cache = createPushSubscriptionCache({ redis, read, now: () => now });
			}
		} else if (message.operation === 'now') {
			now = message.value;
		} else if (message.operation === 'close') {
			if (cache.close) {
				await cache.close();
			} else {
				cache.dispose();
			}
			await redis.quit(); await database.destroy();
		} else {
			result = await cache[message.operation]('alice');
		}
		process.send({ id: message.id, result });
		if (message.operation === 'close') {
			process.disconnect();
		}
	} catch(error) {
		process.send({ id: message.id, error: error.stack });
	}
});
