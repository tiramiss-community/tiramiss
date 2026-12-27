/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { UnrecoverableError } from 'bullmq';
import { expect, test, vi } from 'vitest';
import { createCleanChartsProcessor, cleanChartsSchedule, cleanChartsJob } from '../../../src/platform/job-queue/clean-charts.js';
import { createLogger } from '../../../src/platform/logger.js';
import observations from '../../../../../docs/superpowers/compatibility/chart-clean/source-observations.json' with { type: 'json' };

const context = { jobName: 'cleanCharts', jobId: 'clean', attempt: 1, timestamp: new Date(0) };
const logger = createLogger('test', () => { });

test('scheduler uses the pinned daily pattern and retention options', () => {
	expect({ name: cleanChartsJob.name, ...cleanChartsSchedule, ...cleanChartsJob.opts }).toEqual(observations.schedule);
});

test.each([{}, { schemaVersion: 1 }])('accepts the legacy or current empty payload %j', async (data) => {
	const clean = vi.fn();
	await createCleanChartsProcessor(clean, logger)(data, context);
	expect(clean).toHaveBeenCalledOnce();
});

test.each([null, [], 1, { schemaVersion: 2 }, { schemaVersion: '1' }, { extra: true }, { schemaVersion: 1, extra: true }])('rejects unsupported payload before reading DB %j', async (data) => {
	const clean = vi.fn();
	await expect(createCleanChartsProcessor(clean, logger)(data as never, context)).rejects.toEqual(new UnrecoverableError('INVALID_JOB_PAYLOAD'));
	expect(clean).not.toHaveBeenCalled();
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
	await expect(createCleanChartsProcessor(async () => {
		throw failure;
	}, brokenLogger)({}, context)).rejects.toBe(failure);
	expect(brokenLogger.info).toHaveBeenCalledOnce();
	expect(brokenLogger.error).toHaveBeenCalledOnce();
});
