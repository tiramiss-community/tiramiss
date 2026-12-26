/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createJobProcessor, parsePeriodicJob } from './processor.js';
import type { JobHandler } from '@mokurokujs/core';
import type { Logger } from '../../application/logger.js';

export const RESYNC_CHARTS = 'resyncCharts';
export const resyncChartsSchedule = { pattern: '0 0 * * *', immediately: false };
export const resyncChartsJob = {
	name: RESYNC_CHARTS, data: { schemaVersion: 1 },
	opts: { removeOnComplete: { age: 604800 }, removeOnFail: { age: 604800 } },
};
export function createResyncChartsProcessor(resync: () => Promise<void>, logger: Logger): JobHandler<Record<string, unknown>, void> {
	return createJobProcessor({
		queue: 'system',
		parse: parsePeriodicJob,
		process: () => resync(),
		logStarted: () => logger.info('charts.resync-started'),
		logCompleted: () => logger.info('charts.resync-completed'),
		logger,
	});
}
