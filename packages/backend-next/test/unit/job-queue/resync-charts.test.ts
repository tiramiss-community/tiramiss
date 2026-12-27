/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { UnrecoverableError } from 'bullmq';
import { expect, test, vi } from 'vitest';
import { createResyncChartsProcessor, resyncChartsSchedule, resyncChartsJob } from '../../../src/platform/job-queue/resync-charts.js';
import { createLogger } from '../../../src/platform/logger.js';
import observations from '../../../../../docs/superpowers/compatibility/chart-resync/source-observations.json' with { type: 'json' };

const context = { jobName: 'resyncCharts', jobId: 'resync', attempt: 1, timestamp: new Date(0) };
const logger = createLogger('test', () => { });

test('scheduler uses the pinned daily pattern and retention options', () => {
	expect({ name: resyncChartsJob.name, ...resyncChartsSchedule, ...resyncChartsJob.opts }).toEqual(observations.schedule);
});

test.each([{}, { schemaVersion: 1 }])('accepts the legacy or current empty payload %j', async (data) => {
	const resync = vi.fn();
	await createResyncChartsProcessor(resync, logger)(data, context);
	expect(resync).toHaveBeenCalledOnce();
});

test.each([null, [], 1, { schemaVersion: 2 }, { schemaVersion: '1' }, { extra: true }, { schemaVersion: 1, extra: true }])('rejects unsupported payload before reading DB %j', async (data) => {
	const resync = vi.fn();
	await expect(createResyncChartsProcessor(resync, logger)(data as never, context)).rejects.toEqual(new UnrecoverableError('INVALID_JOB_PAYLOAD'));
	expect(resync).not.toHaveBeenCalled();
});

test('propagates the original DB failure even when logging fails', async () => {
	const failure = Error('database');
	const brokenLogger = {
		...logger,
		info: vi.fn(() => {
			throw Error('logger');
		}),
		error: vi.fn(() => {
			throw Error('logger');
		}),
	};
	await expect(createResyncChartsProcessor(async () => {
		throw failure;
	}, brokenLogger)({}, context)).rejects.toBe(failure);
	expect(brokenLogger.info).toHaveBeenCalledOnce();
	expect(brokenLogger.error).toHaveBeenCalledOnce();
});
