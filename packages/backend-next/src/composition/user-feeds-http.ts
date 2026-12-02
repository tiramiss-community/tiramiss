/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createUserFeedsApi } from '../http/user-feeds-api.js';
import { createUserFeedReader } from '../platform/database/user-feeds.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeConfig } from '../config/types.js';
import type { RuntimeResources } from './create-runtime.js';

export function createUserFeedsHttp(resources: Pick<RuntimeResources, 'dataSource' | 'meta' | 'logger'>, config: RuntimeConfig) {
	return createUserFeedsApi({
		reader: createUserFeedReader(resources.dataSource.manager, { url: config.url, ...config.noteMedia, createdAtFromId: createIdCodec(config.id).createdAtFromId }),
		url: config.url, now: Date.now, readSettings: resources.meta.fetch,
		reportError: (error, id) => resources.logger.error('web.feed-error', { error, id }),
	});
}
