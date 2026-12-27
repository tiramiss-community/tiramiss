/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createJobProcessor, parsePeriodicJob } from './processor.js';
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
	return createJobProcessor({
		queue: 'system',
		parse: parsePeriodicJob,
		process: async (_input, context) => {
			const job = context.rawJob as Pick<Job, 'log' | 'updateProgress'> | undefined;
			const report = (error: unknown) => writeWorkerLog(() => logger.error('job.progress-failed', { queue: 'system', jobId: context.jobId, error }));
			const pending = new Set<Promise<unknown>>();
			const track = (write: Promise<unknown>) => {
				const handled = write.catch(report).finally(() => pending.delete(handled));
				pending.add(handled);
			};

			try {
				return await clean(job ? {
					log: message => track(job.log(message)),
					updateProgress: progress => track(job.updateProgress(progress)),
				} : undefined);
			} finally {
				await Promise.all(pending);
			}
		},
		logCompleted: result => logger.info('remote-notes.cleaned', { ...result }),
		logger,
	});
}
