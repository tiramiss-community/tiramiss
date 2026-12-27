/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createJobProcessor, parsePeriodicJob } from './processor.js';
import type { JobHandler } from '@mokurokujs/core';
import type { Logger } from '../../application/logger.js';
export const CHECK_EXPIRED_MUTINGS = 'checkExpiredMutings';
export const expiredMutingsSchedule = { pattern: '*/5 * * * *', immediately: false };
export const expiredMutingsJob = {
	name: CHECK_EXPIRED_MUTINGS, data: { schemaVersion: 1 },
	opts: { removeOnComplete: { age: 604800 }, removeOnFail: { age: 604800 } },
};
export function createExpiredMutingsProcessor(erase: () => Promise<void>, logger: Logger): JobHandler<Record<string, unknown>, void> {
	return createJobProcessor({
		queue: 'system',
		parse: parsePeriodicJob,
		process: () => erase(),
		logStarted: () => logger.info('expired-mutings.started'),
		logCompleted: () => logger.info('expired-mutings.completed'),
		logger,
	});
}
