/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createUserMuteCache } from '../../src/platform/user-mute-cache.js';
import { createPinnedChannelCache } from '../helpers/channel-mute-source.js';
for (const namespace of ['userMutings', 'renoteMutings'] as const) {
	test(`${namespace} matches literal RedisKVCache cold fetch, refresh and memory/Redis expiry`, async () => {
		async function run(source: boolean) {
			let clock = 0;
			let rows = new Set(['bob']);
			const storage = new Map<string, string>();
			const writes: object[] = [];
			const redis = {
				get: async (key: string) => storage.get(key) ?? null,
				set: async (key: string, value: string, mode: string, seconds: number) => {
					storage.set(key, value);
					writes.push({ value, mode, seconds });
				},
				del: async (key: string) => {
					storage.delete(key);
				},
			};
			const cache = source
				? createPinnedChannelCache(
						redis,
						async () => rows,
						() => clock,
					)
				: createUserMuteCache({ redis, namespace, read: async () => rows, now: () => clock });
			const snapshot: string[][] = [];
			try {
				const key = `kvcache:${source ? 'channelMutingChannels' : namespace}:alice`;
				snapshot.push([...(await cache.fetch('alice'))]);
				rows = new Set(['carol']);
				snapshot.push([...(await cache.fetch('alice'))]);
				await cache.refresh('alice');
				snapshot.push([...(await cache.fetch('alice'))]);
				storage.set(key, '["dave"]');
				clock = 60000;
				snapshot.push([...(await cache.fetch('alice'))]);
				clock++;
				snapshot.push([...(await cache.fetch('alice'))]);
				await cache.delete('alice');
				snapshot.push([...(await cache.fetch('alice'))]);
				return { snapshot, writes, stored: storage.get(key) };
			} finally {
				if ('dispose' in cache) {
					cache.dispose();
				} else {
					await cache.close();
				}
			}
		}

		expect(await run(false)).toEqual(await run(true));
	});
}
test('close waits accepted refresh and later fetch is rejected', async () => {
	let release!: (value: Set<string>) => void;
	const read = new Promise<Set<string>>((resolve) => {
		release = resolve;
	});
	const cache = createUserMuteCache({
		namespace: 'userMutings',
		redis: { get: async () => null, set: async () => {}, del: async () => {} },
		read: async () => read,
	});
	const refresh = cache.refresh('alice');
	let closed = false;
	const close = cache.close().then(() => {
		closed = true;
	});
	await Promise.resolve();
	expect(closed).toBe(false);
	await expect(cache.fetch('alice')).rejects.toThrow('closed');
	release(new Set(['bob']));
	await Promise.all([refresh, close]);
	expect(closed).toBe(true);
});

test('literal cache and new cache both update memory before a failed Redis write', async () => {
	for (const source of [true, false]) {
		const redis = {
			get: async () => null,
			set: async () => {
				throw new Error('Redis unavailable');
			},
			del: async () => {},
		};
		const cache = source
			? createPinnedChannelCache(
					redis,
					async () => new Set(['bob']),
					() => 0,
				)
			: createUserMuteCache({ redis, namespace: 'renoteMutings', read: async () => new Set(['bob']), now: () => 0 });
		try {
			await expect(cache.refresh('alice')).rejects.toThrow('Redis unavailable');
			expect([...(await cache.fetch('alice'))]).toEqual(['bob']);
		} finally {
			if ('dispose' in cache) {
				cache.dispose();
			} else {
				await cache.close();
			}
		}
	}
});
