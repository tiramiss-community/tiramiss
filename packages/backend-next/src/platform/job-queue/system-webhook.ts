/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { UnrecoverableError } from 'bullmq';
import { OutboundStatusError } from '../../application/outbound-http.js';
import { systemWebhookEventTypes } from '../../modules/system-webhook/public.js';
import { failedJobFields, safeJobDestination, writeWorkerLog } from './worker-logging.js';
import type { JobHandler } from '@mokurokujs/core';
import type { OutboundSend } from '../../application/outbound-http.js';
import type { SystemWebhookEvent, SystemWebhookEventType, SystemWebhookTarget } from '../../modules/system-webhook/public.js';
import type { Logger } from '../../application/logger.js';

export const SYSTEM_WEBHOOK_DELIVER = 'systemWebhookDeliver';

export interface StoredSystemWebhookJob {
	type: SystemWebhookEventType; content: object; webhookId: string; to: string; secret: string; createdAt: number; eventId: string;
}

export function systemWebhookJob(target: SystemWebhookTarget, event: SystemWebhookEvent, createdAt: number, eventId: string, attempts = 4) {
	const data: StoredSystemWebhookJob = { ...event, webhookId: target.id, to: target.url, secret: target.secret, createdAt, eventId };
	return {
		name: target.id,
		data,
		opts: { attempts, backoff: { type: 'custom' as const }, removeOnComplete: { age: 604800, count: 30 }, removeOnFail: { age: 604800, count: 100 } },
	};
}

export function isSystemWebhookJob(value: unknown): value is StoredSystemWebhookJob {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		return false;
	}
	const job = value as Record<string, unknown>;
	return systemWebhookEventTypes.some(type => type === job.type)
		&& typeof job.content === 'object' && job.content !== null && !Array.isArray(job.content)
		&& ['webhookId', 'to', 'secret', 'eventId'].every(key => typeof job[key] === 'string')
		&& typeof job.createdAt === 'number' && Number.isFinite(job.createdAt);
}

export function createSystemWebhookProcessor(options: {
	send: OutboundSend;
	url: string;
	update(id: string, sentAt: Date, status: number): Promise<void>;
	clock(): number;
	logger: Logger;
}) {
	const pending = new Set<Promise<void>>();
	const host = new URL(options.url).host;

	function updateResult(id: string, status: number) {
		const sentAt = new Date(options.clock());
		const work = Promise.resolve().then(() => options.update(id, sentAt, status)).catch(error => {
			writeWorkerLog(() => options.logger.error('system-webhook.status-update-failed', { webhookId: id, error }));
		});
		pending.add(work);
		void work.then(() => pending.delete(work));
	}

	const process: JobHandler<StoredSystemWebhookJob, string> = async (job, context) => {
		try {
			if (!isSystemWebhookJob(job)) {
				throw new UnrecoverableError('Invalid system webhook job');
			}

			let status: number;
			try {
				const response = await options.send(job.to, {
					method: 'POST',
					headers: {
						'User-Agent': 'Misskey-Hooks', 'X-Misskey-Host': host, 'X-Misskey-Hook-Id': job.webhookId,
						'X-Misskey-Hook-Secret': job.secret, 'Content-Type': 'application/json',
					},
					body: JSON.stringify({
						server: options.url, hookId: job.webhookId, eventId: job.eventId,
						createdAt: job.createdAt, type: job.type, body: job.content,
					}),
				});
				status = response.status;
			} catch (error) {
				updateResult(job.webhookId, error instanceof OutboundStatusError ? error.statusCode : 1);
				if (error instanceof OutboundStatusError) {
					const message = `${error.statusCode} ${error.statusMessage}`;
					throw error.isRetryable ? new Error(message) : new UnrecoverableError(message);
				}
				throw error;
			}
			updateResult(job.webhookId, status);
			return 'Success';
		} catch (error) {
			writeWorkerLog(() => options.logger.error('job.failed', {
				queue: SYSTEM_WEBHOOK_DELIVER, ...failedJobFields(context), jobName: context.jobName,
				to: safeJobDestination((job as { to?: unknown } | null)?.to),
				error: error instanceof Error ? error : { name: 'UnknownError' },
			}));
			throw error;
		}
	};

	return {
		process,
		async idle() {
			await Promise.all(pending);
		},
	};
}
