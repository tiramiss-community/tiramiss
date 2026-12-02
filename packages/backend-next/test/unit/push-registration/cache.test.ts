/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createPushSubscriptionCache } from '../../../src/platform/push-subscription-cache.js';
test('cache refresh keeps other process memory until three minutes and Redis for one hour', async () => {
	let now = 0;
	let stored = '[1]';
	const redis = {
		get: async () => stored, set: async (_key: string, value: string, _mode: string, seconds: number) => {
			expect(seconds).toBe(3600); stored = value; return 'OK';
		}
	};
	let rows = [1];
	const create = () => createPushSubscriptionCache({ redis, read: async () => rows, now: () => now });
	const a = create(), b = create();
	expect(await a.fetch('alice')).toEqual([1]);
	expect(await b.fetch('alice')).toEqual([1]);
	rows = [2];
	await a.refresh('alice');
	expect(await a.fetch('alice')).toEqual([2]);
	expect(await b.fetch('alice')).toEqual([1]);
	now = 180001;
	expect(await b.fetch('alice')).toEqual([2]);
	await a.close(); await b.close();
});
