/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createHealthCheck } from '../../src/platform/health.js';

test('a failed probe responds immediately while shutdown waits for accepted probes', async () => {
	let release!: () => void;
	const pending = new Promise<void>(resolve => {
 release = resolve; 
});
	const ok = { ping: async () => {} };
	const health = createHealthCheck({ dataSource: { query: async () => pending }, redis: { ping: async () => {
 throw Error('private-health-marker'); 
} }, publisher: ok, subscriber: ok, timelinesRedis: ok, reactionsRedis: ok }, {});
	expect(await health.check()).toBe(false);
	let closed = false;
	const closing = health.close().then(() => {
 closed = true; 
});
	await Promise.resolve();
	expect(closed).toBe(false);
	release();
	await closing;
	expect(closed).toBe(true);
});
