/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { userWebhookJob } from '../../../src/platform/job-queue/user-webhook.js';
import type { UserWebhookEvent } from '../../../src/platform/job-queue/user-webhook.js';

const events: UserWebhookEvent[] = [
	...(['note', 'reply', 'renote', 'mention'] as const).map(type => ({ type, content: { note: { id: 'n' } } })),
	...(['follow', 'unfollow', 'followed'] as const).map(type => ({ type, content: { user: { id: 'target' } } })),
];

test.each(events)('$type snapshots its content, destination and secret with upstream retry settings', event => {
	const job = userWebhookJob({ id: 'h', userId: 'u', url: 'https://example.test', secret: 's' }, event, 123, 'event');
	expect(job).toEqual({ name: 'h', data: { webhookId: 'h', userId: 'u', to: 'https://example.test', secret: 's', ...event, createdAt: 123, eventId: 'event' }, opts: { attempts: 4, backoff: { type: 'custom' }, removeOnComplete: { age: 604800, count: 30 }, removeOnFail: { age: 604800, count: 100 } } });
});

test('processor delivers the captured body and headers and does not wait for status update', async () => {
	const { createUserWebhookProcessor, userWebhookJob } = await import('../../../src/platform/job-queue/user-webhook.js');
	let sent: { url: string; options: any } | undefined;
	let release!: () => void;
	const update = new Promise<void>(resolve => {
		release = resolve;
	});
	const statuses: number[] = [];
	const processor = createUserWebhookProcessor({
		url: 'https://source.test:444',
		send: async (url, options) => {
			sent = { url, options }; return { status: 204 } as any;
		},
		update: async (_id, status) => {
			statuses.push(status); await update;
		}, report: () => {},
	});
	const job = userWebhookJob({ id: 'h', userId: 'u', url: 'https://old.test', secret: 'secret' }, { type: 'note', content: { note: { id: 'n' } } }, 123, 'event').data;
	expect(await processor.process(job)).toBe('Success');
	expect(sent?.url).toBe('https://old.test');
	expect(sent?.options.headers).toEqual({ 'User-Agent': 'Misskey-Hooks', 'X-Misskey-Host': 'source.test:444', 'X-Misskey-Hook-Id': 'h', 'X-Misskey-Hook-Secret': 'secret', 'Content-Type': 'application/json' });
	expect(JSON.parse(sent!.options.body)).toEqual({ server: 'https://source.test:444', hookId: 'h', userId: 'u', eventId: 'event', createdAt: 123, type: 'note', body: { note: { id: 'n' } } });
	expect(statuses).toEqual([204]);
	release(); await processor.idle();
});

test.each([[400, true], [408, true], [429, false], [500, false]] as const)('HTTP %i applies upstream terminal/retry classification', async (status, terminal) => {
	const { OutboundStatusError } = await import('../../../src/application/outbound-http.js');
	const { UnrecoverableError } = await import('bullmq');
	const { createUserWebhookProcessor, userWebhookJob } = await import('../../../src/platform/job-queue/user-webhook.js');
	const statuses: number[] = [];
	const processor = createUserWebhookProcessor({ url: 'https://source.test', send: async () => {
		throw new OutboundStatusError('failed', status, 'failure');
	}, update: async (_id, value) => {
		statuses.push(value);
	}, report: () => {} });
	const job = userWebhookJob({ id: 'h', userId: 'u', url: 'https://old.test', secret: '' }, { type: 'note', content: { note: {} } }, 1, 'event').data;
	const error = await processor.process(job).catch(error => error);
	expect(error instanceof UnrecoverableError).toBe(terminal);
	expect(statuses).toEqual([status]);
});

test('failed attempts are logged without the job secret or body', async () => {
	const { createUserWebhookJobProcessor, userWebhookJob } = await import('../../../src/platform/job-queue/user-webhook.js');
	const { createTestLogger: createLogger } = await import('../../helpers/logger.js');
	const lines: string[] = [];
	const process = createUserWebhookJobProcessor(async () => {
		throw new Error('failure');
	}, createLogger('test', line => lines.push(line)));
	const data = userWebhookJob({ id: 'h', userId: 'u', url: 'https://old.test', secret: 'private-secret' }, { type: 'note', content: { note: { text: 'private-body' } } }, 1, 'event').data;
	await expect(process(data, { jobId: 'job', jobName: 'h', attempt: 2, timestamp: new Date(0), rawJob: { opts: { attempts: 4 } } })).rejects.toThrow('failure');
	expect(JSON.parse(lines[0])).toMatchObject({ event: 'job.failed', queue: 'userWebhookDeliver', to: 'https://old.test', attemptsMade: 1, maxAttempts: 4, ageMs: expect.any(Number), error: { name: 'Error' } });
	expect(lines.join('\n')).not.toContain('private-secret');
	expect(lines.join('\n')).not.toContain('private-body');
});

test('diagnostics for a malformed saved payload preserve the processor error', async () => {
	const { createUserWebhookJobProcessor } = await import('../../../src/platform/job-queue/user-webhook.js');
	const failure = new Error('controlled invalid payload');
	const processor = createUserWebhookJobProcessor(async () => {
		throw failure;
	}, { info() {}, error() {} });
	await expect(processor(null as never, { jobId: 'bad', jobName: 'hook', attempt: 1, timestamp: new Date() })).rejects.toBe(failure);
});

test.each(['private-secret', { message: 'private-secret' }])('non-Error failures are classified without serializing the thrown value', async failure => {
	const { createUserWebhookJobProcessor } = await import('../../../src/platform/job-queue/user-webhook.js');
	const { createTestLogger: createLogger } = await import('../../helpers/logger.js');
	const lines: string[] = [];
	const processor = createUserWebhookJobProcessor(async () => {
		throw failure;
	}, createLogger('worker', line => lines.push(line)));
	const data = userWebhookJob({ id: 'h', userId: 'u', url: 'https://old.test', secret: '' }, { type: 'note', content: { note: {} } }, 0, 'event').data;
	await expect(processor(data, { jobId: 'bad', jobName: 'hook', attempt: 1, timestamp: new Date() })).rejects.toBe(failure);
	expect(JSON.parse(lines[0])).toMatchObject({ error: { name: 'UnknownError' } });
	expect(lines.join('\n')).not.toContain('private-secret');
});
