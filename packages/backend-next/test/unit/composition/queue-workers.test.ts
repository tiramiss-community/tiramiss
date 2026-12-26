/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { JobRuntime } from '@mokurokujs/core';
import { beforeEach, expect, test, vi } from 'vitest';
import { startQueueWorkers } from '../../../src/composition/queue-workers.js';
import { testConfig } from '../../helpers/database.js';
import type { BullmqManagerError } from '@mokurokujs/bullmq-adapter';
import type { RuntimeResources } from '../../../src/composition/create-runtime.js';
import type { BusinessQueueName } from '../../../src/platform/job-queue/business-jobs.js';

const state = vi.hoisted(() => ({
	onError: undefined as ((event: BullmqManagerError) => void) | undefined,
	start: vi.fn(async () => {}), stop: vi.fn(async () => {}),
	handle: vi.fn(), userMuteIdle: vi.fn(async () => {}), channelMuteIdle: vi.fn(async () => {}), retentionIdle: vi.fn(async () => {}), cleanupIdle: vi.fn(async () => {}), deliverIdle: vi.fn(async () => {}), webhookIdle: vi.fn(async () => {}),
	closed: new Set<BusinessQueueName>(['deliver', 'userWebhookDeliver', 'endedPollNotification', 'system']),
}));
vi.mock(import('../../../src/platform/job-queue/runtime.js'), () => ({ createBusinessJobRuntime: options => {
	state.onError = options.onError;
	const unexpected = (): never => {
		throw new Error('Unexpected job runtime call');
	};
	return {
		runtime: new JobRuntime({ registerHandler: state.handle, start: state.start, stop: unexpected, enqueue: unexpected, enqueueBulk: unexpected, pauseAll: unexpected, resumeAll: unexpected, pauseQueue: unexpected, resumeQueue: unexpected }),
		assertOpen: unexpected, queue: unexpected, stop: state.stop, closedWorkerQueues: async () => state.closed,
	};
} }));
vi.mock(import('../../../src/composition/deliver-job.js'), () => ({ createDeliverJobHandler: () => ({ process: async () => ({ kind: 'done', result: 'Success' }), idle: state.deliverIdle }) }));
vi.mock(import('../../../src/composition/retention-job.js'), () => ({ createRetentionHandler: () => ({ process: async () => {}, idle: state.retentionIdle }) }));
vi.mock(import('../../../src/composition/daily-cleanup-job.js'), () => ({ createDailyCleanupHandler: () => ({ process: async () => {}, idle: state.cleanupIdle }) }));
vi.mock(import('../../../src/composition/clean-remote-notes-job.js'), () => ({ createCleanRemoteNotesHandler: () => async () => ({ deletedCount: 0, oldest: null, newest: null, cursor: null, skipped: false, transientErrors: 0 }) }));
vi.mock(import('../../../src/composition/poll-ended-job.js'), () => ({ createPollEndedHandler: () => async () => {} }));
vi.mock(import('../../../src/platform/job-queue/user-webhook.js'), async original => ({
	...await original(),
	createUserWebhookProcessor: () => ({ process: async () => 'Success', idle: state.webhookIdle }),
}));
const logger = { error: vi.fn() };
const resources = { announcementArchives: { archive: async () => false }, userMuting: { idle: state.userMuteIdle }, channelMuting: { idle: state.channelMuteIdle }, logger, outboundHttp: { send: vi.fn() }, dataSource: {} } as unknown as RuntimeResources;

function event(reason: BullmqManagerError['reason']): BullmqManagerError {
	return { queue: 'deliver', resource: 'worker', reason, error: new Error('diagnostic'), connection: 'command' } as BullmqManagerError;
}

beforeEach(() => {
	vi.clearAllMocks();
	state.start.mockImplementation(async () => {});
	state.stop.mockImplementation(async () => {});
	state.closed = new Set(['deliver', 'userWebhookDeliver', 'endedPollNotification', 'system']);
});

test('registers queue defaults and named system handlers before starting and waits for readiness', async () => {
	let release!: () => void;
	state.start.mockImplementation(async () => {
		await new Promise<void>(resolve => {
			release = resolve;
		});
	});
	let ready = false;
	const pending = startQueueWorkers(resources, testConfig(), () => {}).then(stop => {
		ready = true; return stop;
	});
	await vi.waitFor(() => expect(state.start).toHaveBeenCalledOnce());
	expect(ready).toBe(false);
	const defaults = ['endedPollNotification', 'userWebhookDeliver', 'systemWebhookDeliver', 'deliver'];
	const systemJobs = ['archiveAnnouncement', 'cleanRemoteNotes', 'clean', 'aggregateRetention', 'resyncCharts', 'cleanCharts', 'checkExpiredMutings'];
	const handlers = new Map(state.handle.mock.calls.map(([definition, , options]) => [definition.name, { queue: definition.options.queue.name, options }]));
	expect(state.handle).toHaveBeenCalledTimes(defaults.length + systemJobs.length);
	for (const name of defaults) {
		expect(handlers.get(name)).toEqual({ queue: name, options: { defaultForQueue: true } });
	}
	for (const name of systemJobs) {
		expect(handlers.get(name)).toEqual({ queue: 'system', options: undefined });
	}
	release();
	await (await pending)();
});

test.each([
	['connection-ended', 'JOB_QUEUE_REDIS_ENDED'], ['run-fulfilled', 'JOB_WORKER_STOPPED'], ['run-rejected', 'JOB_WORKER_FAILED'],
] as const)('%s propagates after readiness with queue identity', async (reason, code) => {
	const failed = vi.fn();
	const stop = await startQueueWorkers(resources, testConfig(), failed);
	state.onError!(event('error'));
	expect(failed).not.toHaveBeenCalled();
	expect(logger.error).not.toHaveBeenCalled();
	state.onError!(event(reason));
	expect(failed).toHaveBeenCalledWith(expect.objectContaining({ code, details: expect.objectContaining({ queue: 'deliver' }) }));
	await stop();
	failed.mockClear();
	state.onError!(event(reason));
	expect(failed).not.toHaveBeenCalled();
});

test.each(['connection-ended', 'run-fulfilled', 'run-rejected'] as const)('%s before startup completes rejects startup', async reason => {
	state.start.mockImplementation(async () => {
		state.onError!(event(reason));
	});
	const failed = vi.fn();
	await expect(startQueueWorkers(resources, testConfig(), failed)).rejects.toMatchObject({ code: reason === 'connection-ended' ? 'JOB_QUEUE_REDIS_ENDED' : reason === 'run-fulfilled' ? 'JOB_WORKER_STOPPED' : 'JOB_WORKER_FAILED' });
	expect(state.stop).toHaveBeenCalledOnce();
	expect(failed).not.toHaveBeenCalled();
});

test('startup cause remains primary when library and application cleanup fail', async () => {
	const primary = new Error('startup');
	state.start.mockRejectedValueOnce(new AggregateError([new Error('library cleanup')], 'startup cleanup', { cause: primary }));
	state.stop.mockRejectedValueOnce(new Error('cleanup'));
	await expect(startQueueWorkers(resources, testConfig(), () => {})).rejects.toBe(primary);
	expect(logger.error).toHaveBeenCalledWith('cleanup.failed', { error: expect.any(AggregateError) });
});

test('stop failure drains only successfully closed workers and waits for all eligible drains', async () => {
	const stop = await startQueueWorkers(resources, testConfig(), () => {});
	state.stop.mockRejectedValueOnce(new Error('queue close'));
	state.closed = new Set(['deliver', 'userWebhookDeliver']);
	state.deliverIdle.mockRejectedValueOnce(new Error('deliver idle'));
	let release!: () => void;
	state.webhookIdle.mockImplementationOnce(async () => {
		await new Promise<void>(resolve => {
			release = resolve;
		});
	});
	let settled = false;
	const pending = stop().catch(error => {
		settled = true; return error;
	});
	await vi.waitFor(() => expect(state.webhookIdle).toHaveBeenCalledOnce());
	expect(settled).toBe(false);
	release();
	const result = await pending;
	expect(result).toBeInstanceOf(AggregateError);
	expect(result.errors).toHaveLength(2);
});

test('worker close rejection skips only that worker drain', async () => {
	const stop = await startQueueWorkers(resources, testConfig(), () => {});
	state.closed.delete('deliver');
	state.stop.mockRejectedValueOnce(new Error('worker close'));
	await expect(stop()).rejects.toBeInstanceOf(AggregateError);
	expect(state.deliverIdle).not.toHaveBeenCalled();
	expect(state.webhookIdle).toHaveBeenCalledOnce();
});

test.each([
	['deliver', 'worker', 'error', false],
	['userWebhookDeliver', 'worker', 'error', false],
	['endedPollNotification', 'worker', 'error', true],
	['deliver', 'queue', 'error', true],
	['deliver', 'worker', 'cleanup', true],
	['deliver', 'worker', 'connection-ended', true],
] as const)('manager diagnostic %s/%s/%s logged=%s preserves nonduplicate diagnostics', async (queue, resource, reason, expected) => {
	const stop = await startQueueWorkers(resources, testConfig(), () => {});
	state.onError!({ ...event(reason), queue, resource } as BullmqManagerError);
	expect(logger.error.mock.calls.some(([name]) => name === 'job-queue.error')).toBe(expected);
	await stop();
});

test('stop waits for daily cleanup drain after the system worker closes', async () => {
	const stop = await startQueueWorkers(resources, testConfig(), () => {});
	let release!: () => void;
	state.cleanupIdle.mockImplementationOnce(async () => {
		await new Promise<void>(resolve => {
			release = resolve;
		});
	});
	let stopped = false;
	const pending = stop().then(() => {
		stopped = true;
	});
	await vi.waitFor(() => expect(state.cleanupIdle).toHaveBeenCalledOnce());
	expect(stopped).toBe(false);
	release();
	await pending;
	expect(stopped).toBe(true);
});

test('failed system worker close does not drain cleanup against an active handler', async () => {
	const stop = await startQueueWorkers(resources, testConfig(), () => {});
	state.closed.delete('system');
	state.stop.mockRejectedValueOnce(new Error('system close'));
	await expect(stop()).rejects.toBeInstanceOf(AggregateError);
	expect(state.cleanupIdle).not.toHaveBeenCalled();
	expect(state.retentionIdle).not.toHaveBeenCalled();
});

test('a failed retention drain waits for the other system work before releasing resources', async () => {
	const stop = await startQueueWorkers(resources, testConfig(), () => {});
	state.retentionIdle.mockRejectedValueOnce(Error('retention drain'));
	let release!: () => void;
	state.cleanupIdle.mockImplementationOnce(() => new Promise(resolve => {
 release = resolve;
}));
	let stopped = false;
	const pending = stop().catch(error => {
 stopped = true; return error;
});
	await vi.waitFor(() => expect(state.retentionIdle).toHaveBeenCalledOnce());
	expect(stopped).toBe(false);
	release();
	expect(await pending).toBeInstanceOf(AggregateError);
});

test('stop waits for retention drain after the system worker closes', async () => {
	const stop = await startQueueWorkers(resources, testConfig(), () => {});
	let release!: () => void;
	state.retentionIdle.mockImplementationOnce(() => new Promise(resolve => {
		release = resolve;
	}));
	let stopped = false;
	const pending = stop().then(() => {
		stopped = true;
	});
	await vi.waitFor(() => expect(state.retentionIdle).toHaveBeenCalledOnce());
	expect(stopped).toBe(false);
	release();
	await pending;
	expect(stopped).toBe(true);
});

test.each(['userMuteIdle', 'channelMuteIdle'] as const)('system worker stop drains detached %s cache refresh before releasing resources', async name => {
	const stop = await startQueueWorkers(resources, testConfig(), () => {});
	let release!: () => void;
	state[name].mockImplementationOnce(() => new Promise<void>(resolve => {
 release = resolve;
}));
	let stopped = false;
	const pending = stop().then(() => {
 stopped = true;
});
	await vi.waitFor(() => expect(state[name]).toHaveBeenCalledOnce());
	expect(stopped).toBe(false);
	release(); await pending;
	expect(stopped).toBe(true);
});
