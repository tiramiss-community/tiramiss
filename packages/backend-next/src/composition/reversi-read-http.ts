/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createReversiPlayRuntime } from './reversi-play.js';
import { ReversiSurrenderError } from '../modules/reversi/play.js';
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
	const play = createReversiPlayRuntime(resources, config, work => {
		const safe = work.catch(error => {
			try {
				resources.logger.error('reversi.operation-failed', { error });
			} catch {
				// Preserve accepted work when diagnostics fail.
			}
		});
		pending.add(safe);
		void safe.finally(() => pending.delete(safe));
	});
	return {
		app: createApiEndpoints({
			authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger),
			endpoints: [...createReversiEndpoints(createReversiReader(store.ports)), ...createReversiMatchmakingEndpoints(matchmaking), {
				name: 'reversi/surrender', access: { requireCredential: true, kind: 'write:account' },
				handle: (access, input) => play.operations.surrender(access, input, matchingStore.ports.actor),
				errors: error => error instanceof ReversiSurrenderError ? { code: error.code, id: error.id, message: error.message } : undefined,
			}],
			logger: resources.logger,
		}),
		async idle() {
			while (pending.size) {
				await Promise.all([...pending]);
			}
			await Promise.all([store.idle(), matchingStore.idle(), play.idle()]);
		},
	};
}
