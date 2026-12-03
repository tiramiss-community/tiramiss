/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createHealthCheck } from '../../src/platform/health.js';

test('a rejected probe returns immediately even when another probe stays unsettled', async () => {
	const pending = new Promise<void>(() => {});
	const ok = { ping: async () => {} };
	const health = createHealthCheck({
		dataSource: { query: async () => pending },
		redis: { ping: async () => {
			throw Error('private-health-marker');
		} },
		publisher: ok, subscriber: ok, timelinesRedis: ok, reactionsRedis: ok,
	}, {});
	for (let attempt = 0; attempt < 3; attempt++) {
		expect(await health.check()).toBe(false);
	}
});
