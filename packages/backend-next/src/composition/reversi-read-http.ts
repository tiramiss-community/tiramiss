/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createReversiReader } from '../modules/reversi/read.js';
import { createReversiStore } from '../platform/database/reversi-read.js';
import { createReversiEndpoints } from '../http/reversi-read-api.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
export function createReversiHttp(resources: Pick<RuntimeResources, 'dataSource' | 'redis' | 'logger'>, config: RuntimeConfig) {
	const ids = createIdCodec(config.id);
	const store = createReversiStore(resources.dataSource.manager, resources.redis, {
		url: config.url, createdAtFromId: ids.createdAtFromId, idFromDate: ids.newId,
		cacheFailed: (error, gameId) => resources.logger.error('reversi.cache-write-failed', { error, gameId }),
	});
	return { app: createApiEndpoints({ authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger), endpoints: createReversiEndpoints(createReversiReader(store.ports)), logger: resources.logger }), idle: store.idle };
}
