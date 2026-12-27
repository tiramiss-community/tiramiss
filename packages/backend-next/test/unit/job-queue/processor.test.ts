/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { UnrecoverableError } from 'bullmq';
import { expect, test, vi } from 'vitest';
import { DiagnosticError } from '../../../src/application/diagnostic-error.js';
import { createJobProcessor, parsePeriodicJob } from '../../../src/platform/job-queue/processor.js';

const context = { jobName: 'name', jobId: 'job', attempt: 1, timestamp: new Date(0) };

test('the work receives the parsed input and its result is returned', async () => {
	const process = vi.fn(async (input: number) => input + 1);
	const logger = { info: vi.fn(), error: vi.fn() };

	expect(await createJobProcessor({ queue: 'q', parse: Number, process, logger })('41', context)).toBe(42);
	expect(process).toHaveBeenCalledWith(41, context);
	expect(logger.info).not.toHaveBeenCalled();
	expect(logger.error).not.toHaveBeenCalled();
});

test('only a malformed payload stops retries', async () => {
	const logger = { info: vi.fn(), error: vi.fn() };
	const malformed = new DiagnosticError('INVALID_JOB_PAYLOAD', { queue: 'q' });
	const unexpected = new TypeError('parser bug');
	const reject = (error: Error) => () => {
		throw error;
	};
	const process = vi.fn(async () => {});

	const thrown = await createJobProcessor({ queue: 'q', parse: reject(malformed), process, logger })({}, context).catch((error: unknown) => error);
	expect(thrown).toBeInstanceOf(UnrecoverableError);
	expect(thrown).toHaveProperty('message', 'INVALID_JOB_PAYLOAD');
	await expect(createJobProcessor({ queue: 'q', parse: reject(unexpected), process, logger })({}, context)).rejects.toBe(unexpected);
	expect(process).not.toHaveBeenCalled();

	await expect(createJobProcessor({ queue: 'q', parse: () => {}, process: async () => reject(malformed)(), logger })({}, context)).rejects.toBe(malformed);
	expect(logger.error.mock.calls.map(([event, fields]) => [event, fields.error])).toEqual([
		['job.failed', malformed], ['job.failed', unexpected], ['job.failed', malformed],
	]);
});

test('a periodic payload is judged by its own keys, not by inherited ones', () => {
	const payload = Object.assign(Object.create({ schemaVersion: 1 }), { extra: true });

	expect(() => parsePeriodicJob(payload)).toThrow(expect.objectContaining({ code: 'INVALID_JOB_PAYLOAD' }));
});
