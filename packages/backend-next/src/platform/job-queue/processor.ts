/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { UnrecoverableError } from 'bullmq';
import { DiagnosticError } from '../../application/diagnostic-error.js';
import { writeWorkerLog } from './worker-logging.js';
import type { JobHandler, JobHandlerContext } from '@mokurokujs/core';
import type { Logger } from '../../application/logger.js';

const INVALID_JOB_PAYLOAD = 'INVALID_JOB_PAYLOAD';

export interface JobProcessorOptions<Input, Result> {
	queue: string;
	parse(data: unknown): Input;
	process(input: Input, context: JobHandlerContext): Promise<Result>;
	logStarted?(): void;
	logCompleted?(result: Result): void;
	logger: Logger;
}

export function createJobProcessor<Payload, Input, Result>(options: JobProcessorOptions<Input, Result>): JobHandler<Payload, Result> {
	const { queue, parse, process, logStarted, logCompleted, logger } = options;

	return async (data, context) => {
		const logFailed = (error: unknown) => writeWorkerLog(() => logger.error('job.failed', { queue, jobId: context.jobId, jobName: context.jobName, attemptsMade: context.attempt - 1, error }));

		let input: Input;
		try {
			input = parse(data);
		} catch (error) {
			logFailed(error);
			throw error instanceof DiagnosticError && error.code === INVALID_JOB_PAYLOAD ? new UnrecoverableError(error.message) : error;
		}

		try {
			if (logStarted) {
				writeWorkerLog(logStarted);
			}
			const result = await process(input, context);
			if (logCompleted) {
				writeWorkerLog(() => logCompleted(result));
			}
			return result;
		} catch (error) {
			logFailed(error);
			throw error;
		}
	};
}

/** 入力の無い定期ジョブの検証。受け付けるのは、本家が保存した空の入力と、今の形式だけ。 */
export function parsePeriodicJob(data: unknown): void {
	if (typeof data === 'object' && data !== null && !Array.isArray(data)) {
		const keys = Object.keys(data);
		if (keys.length === 0 || (keys.length === 1 && keys[0] === 'schemaVersion' && (data as Record<string, unknown>).schemaVersion === 1)) {
			return;
		}
	}
	throw new DiagnosticError(INVALID_JOB_PAYLOAD, { queue: 'system' });
}
