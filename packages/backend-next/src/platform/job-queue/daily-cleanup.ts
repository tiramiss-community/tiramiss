/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createJobProcessor, parsePeriodicJob } from './processor.js';
import type { JobHandler } from '@mokurokujs/core';
import type { Logger } from '../../application/logger.js';
export const CLEAN = 'clean';
export const dailyCleanupSchedule = { pattern: '0 0 * * *', immediately: false };
export const dailyCleanupJob = {
	name: CLEAN, data: { schemaVersion: 1 },
	opts: { removeOnComplete: { age: 604800 }, removeOnFail: { age: 604800 } },
};
export function createDailyCleanupProcessor(clean: () => Promise<void>, logger: Logger): JobHandler<Record<string, unknown>, void> {
	return createJobProcessor({
		queue: 'system',
		parse: parsePeriodicJob,
		process: () => clean(),
		logStarted: () => logger.info('daily-cleanup.started'),
		logCompleted: () => logger.info('daily-cleanup.completed'),
		logger,
	});
}
