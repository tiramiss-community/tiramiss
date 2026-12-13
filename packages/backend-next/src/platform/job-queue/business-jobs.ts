/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { randomUUID } from 'node:crypto';
import { defineJob } from '@mokurokujs/core';
import { defineQueueForBullMQ } from '@mokurokujs/bullmq-adapter';
import { AGGREGATE_RETENTION } from './retention.js';
import { CLEAN_CHARTS } from './clean-charts.js';
import { RESYNC_CHARTS } from './resync-charts.js';
import { CHECK_EXPIRED_MUTINGS } from './expired-mutings.js';
import { CLEAN } from './daily-cleanup.js';
import { CLEAN_REMOTE_NOTES } from './clean-remote-notes.js';
import { baseQueueOptions, baseWorkerOptions } from './connection.js';
import { DELIVER, deliverJobs, deliverWorkerOptions, httpRelatedBackoff } from './deliver.js';
import { ENDED_POLL_NOTIFICATION, pollEndedJobOptions } from './ended-poll-notification.js';
import { USER_WEBHOOK_DELIVER, userWebhookJob } from './user-webhook.js';
import { SYSTEM_WEBHOOK_DELIVER, systemWebhookJob } from './system-webhook.js';
import { POST_SCHEDULED_NOTE, createScheduledNoteProducer } from './scheduled-note.js';
import { SYSTEM, ARCHIVE_ANNOUNCEMENT, announcementArchiveJob } from './announcement-archive.js';
import type { CleanRemoteNotesResult } from '../../modules/maintenance/public.js';
import type { AnnouncementArchiveJob } from './announcement-archive.js';
import type { JobDefinition } from '@mokurokujs/core';
import type { BullMQQueueDefinition } from '@mokurokujs/bullmq-adapter';
import type { RedisConfig } from '../../config/types.js';
import type { DeliverJob, DeliverBatch, DeliverOne } from '../../modules/federation/public.js';
import type { PollEndedJob } from './ended-poll-notification.js';
import type { StoredUserWebhookJob, UserWebhookEvent, UserWebhookTarget } from './user-webhook.js';
import type { SystemWebhookEvent, SystemWebhookTarget } from '../../modules/system-webhook/public.js';
import type { StoredSystemWebhookJob } from './system-webhook.js';
import type { OwnedBusinessJobRuntime } from './runtime.js';

export type BusinessQueueName = 'endedPollNotification' | 'deliver' | 'userWebhookDeliver' | 'systemWebhookDeliver' | 'system';
export interface BusinessJobConfig {
	redis: RedisConfig;
	connectTimeoutMs: number;
	deliverJobMaxAttempts?: number;
	deliverJobConcurrency?: number;
	deliverJobPerSec?: number;
}
export interface BusinessJobDefinitions {
	readonly queues: readonly BullMQQueueDefinition[];
	readonly scheduledNoteQueue: BullMQQueueDefinition;
	readonly aggregateRetention: JobDefinition<Record<string, unknown>, void>;
	readonly cleanCharts: JobDefinition<Record<string, unknown>, void>;
	readonly resyncCharts: JobDefinition<Record<string, unknown>, void>;
	readonly checkExpiredMutings: JobDefinition<Record<string, unknown>, void>;
	readonly clean: JobDefinition<Record<string, unknown>, void>;
	readonly cleanRemoteNotes: JobDefinition<Record<string, unknown>, CleanRemoteNotesResult>;
	readonly announcementArchive: JobDefinition<AnnouncementArchiveJob, void>;
	readonly pollEnded: JobDefinition<PollEndedJob, void>;
	readonly deliver: JobDefinition<DeliverJob, string>;
	readonly userWebhook: JobDefinition<StoredUserWebhookJob, string>;
	readonly systemWebhook: JobDefinition<StoredSystemWebhookJob, string>;
}
export interface BusinessJobProducers {
	readonly scheduledNotes: ReturnType<typeof createScheduledNoteProducer>;
	clearAnnouncementArchive(announcementId: string, autoArchiveAt: Date): Promise<void>;
	scheduleAnnouncementArchive(announcementId: string, autoArchiveAt: Date): Promise<void>;
	schedulePollEnded(input: { noteId: string; delayMs: number }): Promise<void>;
	deliverMany(batch: DeliverBatch): Promise<void>;
	deliverOne(input: DeliverOne): Promise<void>;
	enqueueSystemWebhook(hook: SystemWebhookTarget, event: SystemWebhookEvent, attempts?: number): Promise<void>;
	enqueueWebhook(hook: UserWebhookTarget, event: UserWebhookEvent, attempts?: number): Promise<void>;
}

export function createBusinessJobDefinitions(config: BusinessJobConfig): BusinessJobDefinitions {
	const { redis, connectTimeoutMs } = config;
	const poll = defineQueueForBullMQ(ENDED_POLL_NOTIFICATION, {
		queueOptions: baseQueueOptions(redis, ENDED_POLL_NOTIFICATION, connectTimeoutMs),
		workerOptions: { ...baseWorkerOptions(redis, ENDED_POLL_NOTIFICATION, connectTimeoutMs), autorun: false },
	}).build();
	const deliver = defineQueueForBullMQ(DELIVER, {
		queueOptions: baseQueueOptions(redis, DELIVER, connectTimeoutMs),
		workerOptions: deliverWorkerOptions(redis, connectTimeoutMs, config),
	}).build();
	const webhook = defineQueueForBullMQ(USER_WEBHOOK_DELIVER, {
		queueOptions: baseQueueOptions(redis, USER_WEBHOOK_DELIVER, connectTimeoutMs),
		workerOptions: {
			...baseWorkerOptions(redis, USER_WEBHOOK_DELIVER, connectTimeoutMs), autorun: false,
			concurrency: 64, limiter: { max: 64, duration: 1000 }, settings: { backoffStrategy: attempts => httpRelatedBackoff(attempts) },
		},
	}).build();
	const systemWebhook = defineQueueForBullMQ(SYSTEM_WEBHOOK_DELIVER, {
		queueOptions: baseQueueOptions(redis, SYSTEM_WEBHOOK_DELIVER, connectTimeoutMs),
		workerOptions: {
			...baseWorkerOptions(redis, SYSTEM_WEBHOOK_DELIVER, connectTimeoutMs), autorun: false,
			concurrency: 16, limiter: { max: 16, duration: 1000 }, settings: { backoffStrategy: attempts => httpRelatedBackoff(attempts) },
		},
	}).build();
	const system = defineQueueForBullMQ(SYSTEM, {
		queueOptions: baseQueueOptions(redis, SYSTEM, connectTimeoutMs),
		workerOptions: { ...baseWorkerOptions(redis, SYSTEM, connectTimeoutMs), autorun: false },
	}).build();
	const scheduledNoteQueue = defineQueueForBullMQ(POST_SCHEDULED_NOTE, {
		queueOptions: baseQueueOptions(redis, POST_SCHEDULED_NOTE, connectTimeoutMs),
	}).build();
	return {
		queues: [poll, deliver, webhook, systemWebhook, system, scheduledNoteQueue],
		scheduledNoteQueue,
		aggregateRetention: defineJob<Record<string, unknown>, void>(AGGREGATE_RETENTION, { queue: system }),
		checkExpiredMutings: defineJob<Record<string, unknown>, void>(CHECK_EXPIRED_MUTINGS, { queue: system }),
		clean: defineJob<Record<string, unknown>, void>(CLEAN, { queue: system }),
		cleanCharts: defineJob<Record<string, unknown>, void>(CLEAN_CHARTS, { queue: system }),
		resyncCharts: defineJob<Record<string, unknown>, void>(RESYNC_CHARTS, { queue: system }),
		cleanRemoteNotes: defineJob<Record<string, unknown>, CleanRemoteNotesResult>(CLEAN_REMOTE_NOTES, { queue: system }),
		announcementArchive: defineJob<AnnouncementArchiveJob, void>(ARCHIVE_ANNOUNCEMENT, { queue: system }),
		pollEnded: defineJob<PollEndedJob, void>(ENDED_POLL_NOTIFICATION, { queue: poll }),
		deliver: defineJob<DeliverJob, string>(DELIVER, { queue: deliver }),
		systemWebhook: defineJob<StoredSystemWebhookJob, string>(SYSTEM_WEBHOOK_DELIVER, { queue: systemWebhook }),
		userWebhook: defineJob<StoredUserWebhookJob, string>(USER_WEBHOOK_DELIVER, { queue: webhook }),
	};
}

export function createBusinessJobProducers(owner: OwnedBusinessJobRuntime, definitions: BusinessJobDefinitions, config: Pick<BusinessJobConfig, 'deliverJobMaxAttempts'>): BusinessJobProducers {
	return {
		scheduledNotes: createScheduledNoteProducer(() => owner.queue(definitions.scheduledNoteQueue), Date.now),
		async clearAnnouncementArchive(announcementId, autoArchiveAt) {
			owner.assertOpen();
			const { opts } = announcementArchiveJob(announcementId, autoArchiveAt, Date.now());
			await owner.queue(definitions.announcementArchive.options.queue!).remove(opts.jobId);
		},
		async scheduleAnnouncementArchive(announcementId, autoArchiveAt) {
			owner.assertOpen();
			const { data, opts } = announcementArchiveJob(announcementId, autoArchiveAt, Date.now());
			const queue = owner.queue(definitions.announcementArchive.options.queue!);
			const existing = await queue.getJob(opts.jobId);
			if (existing) {
				const state = await existing.getState();
				if (state !== 'completed' && state !== 'failed') {
					return;
				}
				await queue.remove(opts.jobId);
			}
			await owner.runtime.enqueue(definitions.announcementArchive, data, { ...opts, jobName: ARCHIVE_ANNOUNCEMENT });
		},
		async schedulePollEnded(input) {
			owner.assertOpen();
			const { name, data, opts } = pollEndedJobOptions(input);
			await owner.runtime.enqueue(definitions.pollEnded, data, { ...opts, jobName: name });
		},
		async deliverMany(batch) {
			owner.assertOpen();
			await owner.runtime.enqueueBulk(definitions.deliver, deliverJobs(batch, config).map(({ name, data, opts }) => ({ payload: data, options: { ...opts, jobName: name } })));
		},
		async deliverOne(input) {
			owner.assertOpen();
			if (input.activity === null || input.to === null) {
				return;
			}
			const [job] = deliverJobs({ user: { id: input.user.id }, activity: input.activity, inboxes: new Map([[input.to, input.isSharedInbox]]) }, config);
			await owner.runtime.enqueue(definitions.deliver, job.data, { ...job.opts, jobName: job.name });
		},
		async enqueueSystemWebhook(hook, event, attempts) {
			owner.assertOpen();
			const { name, data, opts } = systemWebhookJob(hook, event, Date.now(), randomUUID(), attempts);
			await owner.runtime.enqueue(definitions.systemWebhook, data, { ...opts, jobName: name });
		},
		async enqueueWebhook(hook, event, attempts) {
			owner.assertOpen();
			const { name, data, opts } = userWebhookJob(hook, event, Date.now(), randomUUID(), attempts);
			await owner.runtime.enqueue(definitions.userWebhook, data, { ...opts, jobName: name });
		},
	};
}
