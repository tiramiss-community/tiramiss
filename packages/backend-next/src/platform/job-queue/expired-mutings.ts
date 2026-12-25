/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { DiagnosticError } from '../../application/diagnostic-error.js';
import { writeWorkerLog } from './worker-logging.js';
import type { JobHandler } from '@mokurokujs/core';
import type { Logger } from '../../application/logger.js';
export const CHECK_EXPIRED_MUTINGS = 'checkExpiredMutings';
export const expiredMutingsSchedule = { pattern: '*/5 * * * *', immediately: false };
export const expiredMutingsJob = {
	name: CHECK_EXPIRED_MUTINGS, data: { schemaVersion: 1 },
	opts: { removeOnComplete: { age: 604800 }, removeOnFail: { age: 604800 } },
};
export function createExpiredMutingsProcessor(erase: () => Promise<void>, logger: Logger): JobHandler<Record<string, unknown>, void> {
	return async (data, context) => {
		try {
			if (!data || typeof data !== 'object' || Array.isArray(data)) {
				throw new DiagnosticError('INVALID_JOB_PAYLOAD', { queue: 'system' });
			}
			const keys = Object.keys(data);
			if (keys.length !== 0 && (keys.length !== 1 || keys[0] !== 'schemaVersion' || data.schemaVersion !== 1)) {
				throw new DiagnosticError('INVALID_JOB_PAYLOAD', { queue: 'system' });
			}
			writeWorkerLog(() => logger.info('expired-mutings.started'));
			await erase();
			writeWorkerLog(() => logger.info('expired-mutings.completed'));
		} catch (error) {
			writeWorkerLog(() => logger.error('job.failed', { queue: 'system', jobId: context.jobId, jobName: context.jobName, attemptsMade: context.attempt - 1, error }));
			throw error;
		}
	};
}
