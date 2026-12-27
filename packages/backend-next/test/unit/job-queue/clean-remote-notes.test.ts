/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { UnrecoverableError } from 'bullmq';
import { expect, test, vi } from 'vitest';
import { createCleanRemoteNotesProcessor, remoteNoteCleanupJob } from '../../../src/platform/job-queue/clean-remote-notes.js';
import { createTestLogger as createLogger } from '../../helpers/logger.js';

const result = { deletedCount: 0, oldest: null, newest: null, cursor: null, skipped: false, transientErrors: 0 };
const context = { jobName: 'cleanRemoteNotes', jobId: 'cleanup', attempt: 1, timestamp: new Date(0) };

test('new scheduler payload identifies exactly version1', () => {
	expect(remoteNoteCleanupJob.data).toEqual({ schemaVersion: 1 });
});

test.each([{}, { schemaVersion: 1 }])('accepts supported cleanup payload %j', async payload => {
	const clean = vi.fn(async () => result);
	const process = createCleanRemoteNotesProcessor(clean, createLogger('test', () => {}));
	expect(await process(payload, context)).toEqual(result);
	expect(clean).toHaveBeenCalledOnce();
});

test.each([
	null, undefined, [], 'cleanup', 1,
	{ schemaVersion: 0 }, { schemaVersion: 2 }, { schemaVersion: -1 },
	{ schemaVersion: 1.5 }, { schemaVersion: '1' }, { schemaVersion: null },
	{ schemaVersion: true }, { schemaVersion: undefined },
	{ extra: true }, { schemaVersion: 1, extra: true },
])('rejects malformed or unknown cleanup payload %j before any cleanup', async payload => {
	const clean = vi.fn(async () => result);
	const logs: Record<string, unknown>[] = [];
	const process = createCleanRemoteNotesProcessor(clean, createLogger('test', line => logs.push(JSON.parse(line))));
	await expect(process(payload as never, context)).rejects.toEqual(new UnrecoverableError('INVALID_JOB_PAYLOAD'));
	expect(clean).not.toHaveBeenCalled();
	expect(logs).toEqual([expect.objectContaining({ event: 'job.failed', jobId: 'cleanup', error: expect.objectContaining({ code: 'INVALID_JOB_PAYLOAD' }) })]);
});
