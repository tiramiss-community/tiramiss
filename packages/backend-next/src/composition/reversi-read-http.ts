/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createReversiMatchmaking } from '../modules/reversi/matchmaking.js';
import { createReversiReader, renderReversi } from '../modules/reversi/read.js';
import { createReversiMatchmakingStore } from '../platform/database/reversi-matchmaking.js';
import { createReversiMatchmakingEndpoints } from '../http/reversi-matchmaking-api.js';
import type { ReversiRow } from '../modules/reversi/read.js';
import { createReversiStore } from '../platform/database/reversi-read.js';
import { createReversiEndpoints } from '../http/reversi-read-api.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
export function createReversiHttp(resources: Pick<RuntimeResources, 'dataSource' | 'redis' | 'logger' | 'postingStream'>, config: RuntimeConfig) {
	const ids = createIdCodec(config.id);
	const store = createReversiStore(resources.dataSource.manager, resources.redis, {
		url: config.url, createdAtFromId: ids.createdAtFromId, idFromDate: ids.newId,
		cacheFailed: (error, gameId) => resources.logger.error('reversi.cache-write-failed', { error, gameId }),
	});
	const matchingStore = createReversiMatchmakingStore(resources.dataSource.manager, resources.redis, {
		newId: ids.newId, createdAtFromId: ids.createdAtFromId, url: config.url, cacheFailed: error => resources.logger.error('reversi.cache-write-failed', { error }),
	});
	const pending = new Set<Promise<unknown>>();
	const matchmaking = createReversiMatchmaking({
		...matchingStore.ports, users: matchingStore.users,
		game: async (row, now) => renderReversi((await store.ports.load([row as ReversiRow], now))[0], ids.createdAtFromId, true),
		publish(userId, type, body) {
			const work = resources.postingStream.reversi(userId, type, body).catch(error => {
				try {
					resources.logger.error('reversi.publish-failed', { error });
				} catch {
					// Diagnostics must not reject accepted publication work.
				}
			});
			pending.add(work);
			void work.finally(() => pending.delete(work));
		},
	});
	return {
		app: createApiEndpoints({
			authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger),
			endpoints: [...createReversiEndpoints(createReversiReader(store.ports)), ...createReversiMatchmakingEndpoints(matchmaking)],
			logger: resources.logger,
		}),
		async idle() {
			await Promise.all([store.idle(), matchingStore.idle(), ...pending]);
		},
	};
}
