/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { UnrecoverableError } from 'bullmq';
import { expect, test, vi } from 'vitest';
import { OutboundStatusError } from '../../../src/application/outbound-http.js';
import { createSystemWebhookProcessor, systemWebhookJob } from '../../../src/platform/job-queue/system-webhook.js';
import { classifyHandoffJob } from '../../../src/platform/job-queue/handoff-policy.js';
import { createPinnedSystemWebhookDelivery } from '../../helpers/system-webhook-source.js';
import type { OutboundSend } from '../../../src/application/outbound-http.js';

const target = { id: 'system-hook', url: 'https://receiver.example/saved', secret: 'captured', on: ['userCreated'] as ['userCreated'], isActive: true };
const context = { jobName: target.id, jobId: 'old-job', attempt: 1, timestamp: new Date(10) };

test.each([
	{ status: 202 },
	{ status: 400, error: new OutboundStatusError('400 Bad Request', 400, 'Bad Request'), terminal: true },
	{ status: 429, error: new OutboundStatusError('429 Too Many Requests', 429, 'Too Many Requests'), terminal: false },
	{ status: 503, error: new OutboundStatusError('503 Service Unavailable', 503, 'Service Unavailable'), terminal: false },
	{ status: 1, error: new Error('network timeout') },
])('pinned job HTTP request and independent status write agree for result $status', async ({ status, error, terminal }) => {
	const url = 'https://sender.example:444';
	const pinned = createPinnedSystemWebhookDelivery([target], 300, 'original-event');
	await pinned.enqueue('userCreated', { id: 'sample' });
	const oldJob = pinned.jobs[0]!;
	const send = vi.fn<OutboundSend>(async () => {
		if (error) {
			throw error;
		}
		return { status, statusText: 'Accepted', finalUrl: target.url, header: () => null, text: async () => '', json: async () => null };
	});
	const oldUpdate = vi.fn(async () => {});
	const oldResult = await pinned.process(oldJob.data, { url, send, update: oldUpdate }).catch(failure => failure);
	const [oldSend] = send.mock.calls;
	send.mockClear();

	const update = vi.fn(async () => {});
	const processor = createSystemWebhookProcessor({ send, url, clock: () => 300, update, logger: { info() {}, error() {} } });
	const job = systemWebhookJob(target, { type: 'userCreated', content: { id: 'sample' } }, 300, 'original-event');
	expect(job).toEqual(oldJob);
	const result = await processor.process(job.data, context).catch((failure: unknown) => failure);
	await processor.idle();
	expect(send.mock.calls).toEqual([oldSend]);
	expect(oldUpdate).toHaveBeenCalledExactlyOnceWith({ id: target.id }, { latestSentAt: new Date(300), latestStatus: status });
	expect(update).toHaveBeenCalledExactlyOnceWith(target.id, new Date(300), status);
	if (terminal !== undefined) {
		expect(result).toBeInstanceOf(Error);
		expect(result instanceof UnrecoverableError).toBe(terminal);
		expect(oldResult instanceof UnrecoverableError).toBe(terminal);
		expect((result as Error).message).toBe((oldResult as Error).message);
	} else {
		expect(result).toBe(oldResult);
	}
});

test('stopped handoff accepts fixed wire data and rejects unknown event, broken content and missing secret', async () => {
	const pinned = createPinnedSystemWebhookDelivery([target], 300, 'original-event');
	await pinned.enqueue('userCreated', { id: 'sample' });
	const job = pinned.jobs[0]!;
	const record = { data: JSON.stringify(job.data), opts: JSON.stringify(job.opts) };
	expect(classifyHandoffJob('systemWebhookDeliver', 'wait', record)).toBeNull();
	for (const changed of [{ type: 'unknown' }, { content: [] }, { secret: undefined }]) {
		expect(classifyHandoffJob('systemWebhookDeliver', 'wait', { ...record, data: JSON.stringify({ ...job.data, ...changed }) })).toBe('INVALID_PAYLOAD');
	}
});
