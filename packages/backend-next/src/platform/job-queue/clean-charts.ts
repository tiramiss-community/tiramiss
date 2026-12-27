/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createJobProcessor, parsePeriodicJob } from './processor.js';
import type { JobHandler } from '@mokurokujs/core';
import type { Logger } from '../../application/logger.js';

export const CLEAN_CHARTS = 'cleanCharts';
export const cleanChartsSchedule = { pattern: '0 0 * * *', immediately: false };
export const cleanChartsJob = {
	name: CLEAN_CHARTS, data: { schemaVersion: 1 },
	opts: { removeOnComplete: { age: 604800 }, removeOnFail: { age: 604800 } },
};
export function createCleanChartsProcessor(clean: () => Promise<void>, logger: Logger): JobHandler<Record<string, unknown>, void> {
	return createJobProcessor({
		queue: 'system',
		parse: parsePeriodicJob,
		process: () => clean(),
		logStarted: () => logger.info('charts.clean-started'),
		logCompleted: () => logger.info('charts.clean-completed'),
		logger,
	});
}
