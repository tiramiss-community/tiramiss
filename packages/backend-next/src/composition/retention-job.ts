/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createRetentionAggregation } from '../modules/retention/public.js';
import { createRetentionStore } from '../platform/database/retention.js';
import { createIdCodec } from '../platform/id-codec.js';
import { writeWorkerLog } from '../platform/job-queue/worker-logging.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
export function createRetentionHandler(resources: Pick<RuntimeResources, 'dataSource' | 'logger'>, config: Pick<RuntimeConfig, 'id'>) {
	return createRetentionAggregation({
		...createRetentionStore(resources.dataSource.manager), newId: createIdCodec(config.id).newId, now: Date.now,
		report: error => writeWorkerLog(() => resources.logger.error('retention.background-failed', { error })),
	});
}
