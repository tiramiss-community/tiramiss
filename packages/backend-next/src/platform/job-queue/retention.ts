/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createJobProcessor, parsePeriodicJob } from './processor.js';
import type { JobHandler } from '@mokurokujs/core';
import type { Logger } from '../../application/logger.js';
export const AGGREGATE_RETENTION = 'aggregateRetention';
export const retentionSchedule = { pattern: '0 0 * * *', immediately: false };
export const retentionJob = {
	name: AGGREGATE_RETENTION, data: { schemaVersion: 1 },
	opts: { removeOnComplete: { age: 604800 }, removeOnFail: { age: 604800 } },
};
export function createRetentionProcessor(aggregate: () => Promise<void>, logger: Logger): JobHandler<Record<string, unknown>, void> {
	return createJobProcessor({
		queue: 'system',
		parse: parsePeriodicJob,
		process: () => aggregate(),
		logStarted: () => logger.info('retention.started'),
		logCompleted: () => logger.info('retention.completed'),
		logger,
	});
}
