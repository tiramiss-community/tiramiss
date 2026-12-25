/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { DiagnosticError } from '../../application/diagnostic-error.js';
import { writeWorkerLog } from './worker-logging.js';
import type { Job } from 'bullmq';
import type { JobHandler } from '@mokurokujs/core';
import type { CleanRemoteNotesResult, CleanupProgress } from '../../modules/maintenance/public.js';
import type { Logger } from '../../application/logger.js';

export const CLEAN_REMOTE_NOTES = 'cleanRemoteNotes';
export const remoteNoteCleanupSchedule = {
	pattern: '0 4 * * *', immediately: false,
};
export const remoteNoteCleanupJob = {
	name: CLEAN_REMOTE_NOTES,
	data: { schemaVersion: 1 },
	opts: { removeOnComplete: { age: 604800 }, removeOnFail: { age: 604800 } },
};

export function createCleanRemoteNotesProcessor(clean: (progress?: CleanupProgress) => Promise<CleanRemoteNotesResult>, logger: Logger): JobHandler<Record<string, unknown>, CleanRemoteNotesResult> {
	return async (data, context) => {
		try {
			if (!data || typeof data !== 'object' || Array.isArray(data)) {
				throw new DiagnosticError('INVALID_JOB_PAYLOAD', { queue: 'system' });
			}
			// Only the pinned empty payload and this job's current format are supported.
			const keys = Object.keys(data);
			if (keys.length !== 0 && (keys.length !== 1 || keys[0] !== 'schemaVersion' || data.schemaVersion !== 1)) {
				throw new DiagnosticError('INVALID_JOB_PAYLOAD', { queue: 'system' });
			}
			const job = context.rawJob as Pick<Job, 'log' | 'updateProgress'> | undefined;
			const report = (error: unknown) => writeWorkerLog(() => logger.error('job.progress-failed', { queue: 'system', jobId: context.jobId, error }));
			const result = await clean(job ? {
				log: message => {
					void job.log(message).catch(report);
				},
				updateProgress: progress => {
					void job.updateProgress(progress).catch(report);
				},
			} : undefined);
			writeWorkerLog(() => logger.info('remote-notes.cleaned', { ...result }));
			return result;
		} catch (error) {
			writeWorkerLog(() => logger.error('job.failed', { queue: 'system', jobId: context.jobId, jobName: context.jobName, attemptsMade: context.attempt - 1, error }));
			throw error;
		}
	};
}
