/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createPageReader, createPageInteractions, createPageLists, createPageWriter, PageWriteError } from '../modules/page/public.js';
import { createPageStore } from '../platform/database/pages.js';
import { createPageEndpoints } from '../http/pages-api.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createIdCodec } from '../platform/id-codec.js';
import { createPageWriteStore } from '../platform/database/page-write.js';
import { createPageWriteEndpoints } from '../http/page-write-api.js';
import { createApiRateLimiter } from '../platform/api-rate-limit.js';
import { ipRateActor } from './flash-http.js';
import type { PageRateLimitedOperation } from '../modules/page/public.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
export function createPagesHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger' | 'redis'>, config: RuntimeConfig) {
	const ids = createIdCodec(config.id);
	const store = createPageStore(resources.dataSource.manager, { url: config.url, ...config.noteMedia, createdAtFromId: ids.createdAtFromId });
	const reader = createPageReader({
		...store,
		writeFailed: (error, pageId) => {
			resources.logger.error('page.content-write-failed', { error, pageId });
		},
	});
	const interactions = createPageInteractions({ ...store, newId: ids.newId, countFailed: (error, pageId) => {
		resources.logger.error('page.count-update-failed', { error, pageId });
	} });
	const lists = createPageLists({ ...store, packMany: reader.packMany, idFromDate: ids.newId });
	const writeStore = createPageWriteStore(resources.dataSource, ids);
	const consume = createApiRateLimiter(resources.redis);

	async function limit(operation: PageRateLimitedOperation, actor: string, factor: number) {
		const exceeded = await consume({ key: `pages/${operation}`, duration: 3600000, max: operation === 'create' ? 10 : 300 }, actor, factor);
		if (exceeded) {
			throw new PageWriteError('rateLimit', exceeded);
		}
	}

	const writer = createPageWriter({
		...writeStore, pack: reader.pack, newId: ids.newId, now: Date.now,
		async limit(operation, userId, now) {
			await limit(operation, userId, await writeStore.readRateLimitFactor(userId, now));
		},
	});
	const app = createApiEndpoints({
		authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger),
		endpoints: [
			...createPageEndpoints(reader, interactions, lists),
			...createPageWriteEndpoints(writer, async (operation, ip) => {
				if (ip !== undefined && config.enableIpRateLimit !== false) {
					await limit(operation, ipRateActor(ip), 1);
				}
			}),
		],
		logger: resources.logger,
	});
	return { app, idle: async () => {
		await Promise.all([reader.idle(), interactions.idle()]);
	} };
}
