/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { UnrecoverableError } from 'bullmq';
import { expect, test, vi } from 'vitest';
import { createExpiredMutingsProcessor } from '../../../src/platform/job-queue/expired-mutings.js';
import type { JobHandler } from '@mokurokujs/core';
const context = { jobId: 'expiry', jobName: 'checkExpiredMutings', attempt: 2 } as Parameters<JobHandler<Record<string, unknown>, void>>[1];
test.each([{}, { schemaVersion: 1 }])('processor accepts legacy and current payload %j, awaits deletion and isolates diagnostic failures', async payload => {
	let release!: () => void;
	const erase = vi.fn(() => new Promise<void>(done => {
 release = done; 
}));
	const logger = { info() {
 throw Error('sink'); 
}, error() {
 throw Error('sink'); 
} };
	let finished = false;
	const task = createExpiredMutingsProcessor(erase, logger)(payload, context).then(() => {
 finished = true; 
});
	expect(finished).toBe(false);
	release(); await task;
	expect(finished).toBe(true);
});
test.each([null, [], { schemaVersion: 2 }, { extra: true }])('invalid payload %j does not erase rows', async payload => {
	const erase = vi.fn();
	await expect(createExpiredMutingsProcessor(erase, { info() {}, error() {} })(payload as Record<string, unknown>, context)).rejects.toEqual(new UnrecoverableError('INVALID_JOB_PAYLOAD'));
	expect(erase).not.toHaveBeenCalled();
});
test('DB failure remains a rejection with job identity even when error logging throws', async () => {
	const failure = Error('database');
	const error = vi.fn(() => {
 throw Error('sink'); 
});
	await expect(createExpiredMutingsProcessor(async () => {
 throw failure; 
}, { info() {}, error })({}, context)).rejects.toBe(failure);
	expect(error).toHaveBeenCalledWith('job.failed', expect.objectContaining({ queue: 'system', jobId: 'expiry', jobName: 'checkExpiredMutings', attemptsMade: 1, error: failure }));
});
