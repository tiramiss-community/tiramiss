/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createExpiredMutingsHandler } from './expired-mutings-job.js';
import { createExpiredMutingsProcessor } from '../platform/job-queue/expired-mutings.js';
import { createCleanChartsHandler } from './clean-charts-job.js';
import { createCleanChartsProcessor } from '../platform/job-queue/clean-charts.js';
import { createRetentionHandler } from './retention-job.js';
import { createResyncChartsProcessor } from '../platform/job-queue/resync-charts.js';
import { createRetentionProcessor } from '../platform/job-queue/retention.js';
import { createDailyCleanupHandler } from './daily-cleanup-job.js';
import { createDailyCleanupProcessor } from '../platform/job-queue/daily-cleanup.js';
import { MiWebhook } from 'backend-upstream/entities';
import { createCleanRemoteNotesProcessor } from '../platform/job-queue/clean-remote-notes.js';
import { createSystemWebhookProcessor } from '../platform/job-queue/system-webhook.js';
import { createSystemWebhookStore } from '../platform/database/system-webhooks.js';
import { createUserWebhookJobProcessor, createUserWebhookProcessor } from '../platform/job-queue/user-webhook.js';
import { createDeliverProcessor } from '../platform/job-queue/deliver.js';
import { createPollEndedProcessor } from '../platform/job-queue/ended-poll-notification.js';
import { createAnnouncementArchiveProcessor } from '../platform/job-queue/announcement-archive.js';
import { createBusinessJobDefinitions } from '../platform/job-queue/business-jobs.js';
import { createBusinessJobRuntime } from '../platform/job-queue/runtime.js';
import { DiagnosticError } from '../application/diagnostic-error.js';
import { createCleanRemoteNotesHandler } from './clean-remote-notes-job.js';
import { createDeliverJobHandler } from './deliver-job.js';
import { createPollEndedHandler } from './poll-ended-job.js';
import type { BusinessQueueName } from '../platform/job-queue/business-jobs.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export type WorkerStop = () => Promise<void>;

export async function startQueueWorkers(resources: RuntimeResources, config: RuntimeConfig, reportFailure: (error: Error) => void): Promise<WorkerStop> {
	let active = false;
	let stopping = false;
	let startupFailure: Error | undefined;
	const connection = { redis: config.redisForJobQueue, connectTimeoutMs: config.processes.startupTimeoutMs };
	const definitions = createBusinessJobDefinitions({
		...connection,
		deliverJobConcurrency: config.outboundHttp.deliverJobConcurrency,
		deliverJobPerSec: config.deliverJob.deliverJobPerSec,
	});
	const owner = createBusinessJobRuntime({
		...connection,
		logger: resources.logger,
		onError: event => {
			const workerEventLogged = event.resource === 'worker' && event.reason === 'error' && (event.queue === 'deliver' || event.queue === 'userWebhookDeliver' || event.queue === 'systemWebhookDeliver');
			if (!workerEventLogged) {
				resources.logger.error('job-queue.error', { queue: event.queue, error: event.error });
			}
			if (stopping || event.reason === 'error' || event.reason === 'cleanup') {
				return;
			}
			const code = event.reason === 'connection-ended' ? 'JOB_QUEUE_REDIS_ENDED' : event.reason === 'run-fulfilled' ? 'JOB_WORKER_STOPPED' : 'JOB_WORKER_FAILED';
			const error = new DiagnosticError(code, { queue: event.queue, error: event.error });
			if (active) {
				reportFailure(error);
			} else {
				startupFailure ??= error;
			}
		},
	});
	const drains = new Map<BusinessQueueName, () => Promise<void>>();
	let stopPromise: Promise<void> | undefined;
	const stop = (): Promise<void> => {
		stopping = true;
		return stopPromise ??= (async () => {
			const errors: unknown[] = [];
			try {
				await owner.stop();
			} catch (error) {
				errors.push(error);
			}
			const closed = await owner.closedWorkerQueues();
			const results = await Promise.allSettled([...drains].filter(([queue]) => closed.has(queue)).map(([, idle]) => idle()));
			for (const result of results) {
				if (result.status === 'rejected') {
					errors.push(result.reason);
				}
			}
			if (errors.length) {
				throw new AggregateError(errors, 'Worker stop failed');
			}
		})();
	};

	try {
		owner.runtime.handle(definitions.resyncCharts, createResyncChartsProcessor(() => resources.noteCharts.resync(), resources.logger));
		const chartCleanup = createCleanChartsHandler(resources);
		owner.runtime.handle(definitions.cleanCharts, createCleanChartsProcessor(chartCleanup.clean, resources.logger));
		const cleanup = createDailyCleanupHandler(resources, config);
		const retention = createRetentionHandler(resources, config);
		drains.set('system', async () => {
			const results = await Promise.allSettled([cleanup.idle(), retention.idle(), chartCleanup.idle(), resources.userMuting.idle(), resources.channelMuting.idle()]);
			const failures = results.filter(result => result.status === 'rejected').map(result => result.reason);
			if (failures.length) {
				throw new AggregateError(failures, 'System work drain failed');
			}
		});
		owner.runtime.handle(definitions.checkExpiredMutings, createExpiredMutingsProcessor(createExpiredMutingsHandler(resources), resources.logger));
		owner.runtime.handle(definitions.aggregateRetention, createRetentionProcessor(retention.process, resources.logger));
		owner.runtime.handle(definitions.clean, createDailyCleanupProcessor(cleanup.process, resources.logger));
		const poll = createPollEndedHandler(resources, config);
		const webhook = createUserWebhookProcessor({
			send: resources.outboundHttp.send, url: config.url,
			update: async (id, status) => {
				await resources.dataSource.manager.getRepository(MiWebhook).update({ id }, { latestSentAt: new Date(), latestStatus: status });
			},
			report: error => resources.logger.error('webhook.status-update-failed', { error }),
		});
		drains.set('userWebhookDeliver', webhook.idle);
		const systemWebhook = createSystemWebhookProcessor({
			send: resources.outboundHttp.send, url: config.url, clock: Date.now, logger: resources.logger,
			update: createSystemWebhookStore(resources.dataSource).updateResult,
		});
		drains.set('systemWebhookDeliver', systemWebhook.idle);
		owner.runtime.handle(definitions.systemWebhook, systemWebhook.process, { defaultForQueue: true });
		const deliver = createDeliverJobHandler(resources, config);
		drains.set('deliver', deliver.idle);
		owner.runtime.handle(definitions.pollEnded, createPollEndedProcessor(poll, resources.logger), { defaultForQueue: true });
		owner.runtime.handle(definitions.userWebhook, createUserWebhookJobProcessor(webhook.process, resources.logger), { defaultForQueue: true });
		owner.runtime.handle(definitions.deliver, createDeliverProcessor(deliver.process, resources.logger), { defaultForQueue: true });
		owner.runtime.handle(definitions.announcementArchive, createAnnouncementArchiveProcessor(resources.announcementArchives.archive, resources.logger));
		owner.runtime.handle(definitions.cleanRemoteNotes, createCleanRemoteNotesProcessor(createCleanRemoteNotesHandler(resources, config), resources.logger));
		await owner.runtime.start({ timeout: config.processes.startupTimeoutMs });
		if (startupFailure) {
			throw startupFailure;
		}
		active = true;
		return stop;
	} catch (error) {
		await stop().catch((cleanupError: unknown) => resources.logger.error('cleanup.failed', { error: cleanupError }));
		// The library aggregate keeps cleanup failures in errors and the startup error in cause.
		let primary = error;
		while (primary instanceof AggregateError && primary.cause !== undefined) {
			primary = primary.cause;
		}
		throw startupFailure ?? primary;
	}
}
