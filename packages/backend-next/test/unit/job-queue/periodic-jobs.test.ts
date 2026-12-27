/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { EventEmitter } from 'node:events';
import { UnrecoverableError } from 'bullmq';
import { expect, test, vi } from 'vitest';
import { createCleanChartsProcessor } from '../../../src/platform/job-queue/clean-charts.js';
import { createCleanRemoteNotesProcessor } from '../../../src/platform/job-queue/clean-remote-notes.js';
import { createDailyCleanupProcessor } from '../../../src/platform/job-queue/daily-cleanup.js';
import { createExpiredMutingsProcessor } from '../../../src/platform/job-queue/expired-mutings.js';
import { createResyncChartsProcessor } from '../../../src/platform/job-queue/resync-charts.js';
import { createRetentionProcessor } from '../../../src/platform/job-queue/retention.js';
import { observeDeliveryWorker } from '../../../src/platform/job-queue/worker-logging.js';
import type { JobHandlerContext } from '@mokurokujs/core';
import type { Worker } from 'bullmq';
import type { Logger } from '../../../src/application/logger.js';
import type { CleanupProgress } from '../../../src/modules/maintenance/public.js';

const cleaned = { deletedCount: 3, oldest: 1, newest: 2, cursor: 'c', skipped: false, transientErrors: 0 };
const context: JobHandlerContext = { jobName: 'periodic', jobId: 'job', attempt: 3, timestamp: new Date(0) };

type Run = (progress?: CleanupProgress) => Promise<void>;
type Process = (data: Record<string, unknown>, context: JobHandlerContext) => Promise<unknown>;

const processors: { job: string; create(run: Run, logger: Logger): Process; started: unknown[][]; completed: unknown[][]; result: unknown }[] = [
	{ job: 'cleanCharts', create: createCleanChartsProcessor, started: [['info', 'charts.clean-started']], completed: [['info', 'charts.clean-completed']], result: undefined },
	{ job: 'resyncCharts', create: createResyncChartsProcessor, started: [['info', 'charts.resync-started']], completed: [['info', 'charts.resync-completed']], result: undefined },
	{ job: 'clean', create: createDailyCleanupProcessor, started: [['info', 'daily-cleanup.started']], completed: [['info', 'daily-cleanup.completed']], result: undefined },
	{ job: 'checkExpiredMutings', create: createExpiredMutingsProcessor, started: [['info', 'expired-mutings.started']], completed: [['info', 'expired-mutings.completed']], result: undefined },
	{ job: 'aggregateRetention', create: createRetentionProcessor, started: [['info', 'retention.started']], completed: [['info', 'retention.completed']], result: undefined },
	{
		job: 'cleanRemoteNotes',
		create: (run, logger) => createCleanRemoteNotesProcessor(async progress => {
			await run(progress);
			return cleaned;
		}, logger),
		started: [], completed: [['info', 'remote-notes.cleaned', cleaned]], result: cleaned,
	},
];

function recorder() {
	const events: unknown[][] = [];
	const write = (level: string) => (...args: unknown[]) => {
		events.push([level, ...args]);
	};
	const logger: Logger = { debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error') };
	return { events, logger };
}

test.each(processors)('$job logs its start before the work and its completion after it', async ({ create, started, completed, result }) => {
	const { events, logger } = recorder();
	let release!: () => void;
	const work = create(() => {
		events.push(['work']);
		return new Promise<void>(resolve => {
			release = resolve;
		});
	}, logger)({ schemaVersion: 1 }, context);

	expect(events).toEqual([...started, ['work']]);
	release();
	expect(await work).toEqual(result);
	expect(events).toEqual([...started, ['work'], ...completed]);
});

test.each(processors)('$job logs a failure once with the finished attempts and rethrows it', async ({ create, started }) => {
	const { events, logger } = recorder();
	const failure = new Error('database');

	await expect(create(async () => {
		throw failure;
	}, logger)({}, context)).rejects.toBe(failure);
	expect(events).toEqual([...started, ['error', 'job.failed', { queue: 'system', jobId: 'job', jobName: 'periodic', attemptsMade: 2, error: failure }]]);
	expect(Object.keys(events.at(-1)?.[2] as object)).toEqual(['queue', 'jobId', 'jobName', 'attemptsMade', 'error']);
});

test.each(processors.flatMap(row => [null, undefined, [], 'text', 1, { schemaVersion: 2 }, { schemaVersion: '1' }, { schemaVersion: undefined }, { extra: true }, { schemaVersion: 1, extra: true }].map(data => ({ ...row, data }))))('$job rejects payload $data without starting or retrying', async ({ create, data }) => {
	const { events, logger } = recorder();
	const run = vi.fn();

	await expect(create(run, logger)(data as never, context)).rejects.toEqual(new UnrecoverableError('INVALID_JOB_PAYLOAD'));
	expect(run).not.toHaveBeenCalled();
	expect(events).toEqual([['error', 'job.failed', {
		queue: 'system', jobId: 'job', jobName: 'periodic', attemptsMade: 2,
		error: expect.objectContaining({ name: 'DiagnosticError', code: 'INVALID_JOB_PAYLOAD', details: { queue: 'system' } }),
	}]]);
});

test.each(processors)('$job keeps its outcome when logging throws', async ({ create, result }) => {
	const fail = () => {
		throw new Error('sink');
	};
	const logger: Logger = { info: fail, error: fail };
	const failure = new Error('database');

	expect(await create(async () => {}, logger)({}, context)).toEqual(result);
	await expect(create(async () => {
		throw failure;
	}, logger)({}, context)).rejects.toBe(failure);
	await expect(create(async () => {}, logger)({ extra: true }, context)).rejects.toThrow(/^INVALID_JOB_PAYLOAD$/);
});

test('remote note cleanup reports a failed progress write without failing the job', async () => {
	const { events, logger } = recorder();
	const logFailure = new Error('log');
	const progressFailure = new Error('progress');
	const rawJob = { log: vi.fn().mockRejectedValue(logFailure), updateProgress: vi.fn().mockRejectedValue(progressFailure) };

	const result = await createCleanRemoteNotesProcessor(async progress => {
		progress?.log('message');
		progress?.updateProgress(50);
		return cleaned;
	}, logger)({}, { ...context, rawJob });

	expect(result).toEqual(cleaned);
	expect(rawJob.log).toHaveBeenCalledWith('message');
	expect(rawJob.updateProgress).toHaveBeenCalledWith(50);
	expect(events).toEqual([
		['error', 'job.progress-failed', { queue: 'system', jobId: 'job', error: logFailure }],
		['error', 'job.progress-failed', { queue: 'system', jobId: 'job', error: progressFailure }],
		['info', 'remote-notes.cleaned', cleaned],
	]);
});

test.each([
	['completes', 'log'], ['completes', 'progress'], ['fails', 'log'], ['fails', 'progress'],
] as const)('remote note cleanup that %s waits for every write when the %s write ends first', async (outcome, first) => {
	const { events, logger } = recorder();
	const failure = new Error('database');
	const progressFailure = new Error('progress');
	let finishLog!: () => void;
	let failProgress!: () => void;
	const rawJob = {
		log: () => new Promise<void>(resolve => {
			finishLog = resolve;
		}),
		updateProgress: () => new Promise<void>((_resolve, reject) => {
			failProgress = () => reject(progressFailure);
		}),
	};
	const settled = vi.fn();
	const work = createCleanRemoteNotesProcessor(async progress => {
		progress?.log('message');
		progress?.updateProgress(50);
		if (outcome === 'fails') {
			throw failure;
		}
		return cleaned;
	}, logger)({}, { ...context, rawJob });
	void work.then(settled, settled);

	const [endFirst, endLast] = first === 'log' ? [finishLog, failProgress] : [failProgress, finishLog];
	endFirst();
	await new Promise(resolve => setImmediate(resolve));
	const progressFailed = ['error', 'job.progress-failed', { queue: 'system', jobId: 'job', error: progressFailure }];
	expect(events).toEqual(first === 'log' ? [] : [progressFailed]);
	expect(settled).not.toHaveBeenCalled();

	endLast();
	if (outcome === 'fails') {
		await expect(work).rejects.toBe(failure);
		expect(events).toEqual([progressFailed, ['error', 'job.failed', expect.objectContaining({ error: failure })]]);
	} else {
		expect(await work).toEqual(cleaned);
		expect(events).toEqual([progressFailed, ['info', 'remote-notes.cleaned', cleaned]]);
	}
});

test('periodic jobs do not subscribe to the events of their queue', () => {
	const worker = new EventEmitter();
	observeDeliveryWorker('system', worker as Worker, recorder().logger);
	expect(worker.eventNames()).toEqual([]);
});
