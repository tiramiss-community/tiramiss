/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createDailyCleanup } from '../modules/maintenance/public.js';
import { createDailyCleanupStore } from '../platform/database/daily-cleanup.js';
import { createIdCodec } from '../platform/id-codec.js';
import { writeWorkerLog } from '../platform/job-queue/worker-logging.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
export function createDailyCleanupHandler(resources: Pick<RuntimeResources, 'dataSource' | 'logger'>, config: Pick<RuntimeConfig, 'id' | 'deactivateAntennaThreshold'>) {
	return createDailyCleanup({
		...createDailyCleanupStore(resources.dataSource.manager, createIdCodec(config.id).newId),
		now: Date.now, deactivateAntennaThreshold: config.deactivateAntennaThreshold ?? 7 * 86400000,
		report: error => writeWorkerLog(() => resources.logger.error('daily-cleanup.background-failed', { error })),
	});
}
