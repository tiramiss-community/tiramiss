/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createChannelMuteRuntime } from '../../src/composition/channel-mute.js';
import { createChannelMuteCache } from '../../src/platform/channel-mute-cache.js';
import { createAccessRequest } from '../../src/modules/access/public.js';
import { createChannelMuting } from '../../src/modules/channel-mute/public.js';
import { channelMuteEndpoint, createPinnedChannelCache } from '../helpers/channel-mute-source.js';
const now = 1700000000000;
const cases = [
	{ name: 'indefinite', operation: 'create', input: { channelId: 'channel' }, exists: true, muted: false },
	{ name: 'null', operation: 'create', input: { channelId: 'channel', expiresAt: null }, exists: true, muted: false },
	{ name: 'zero means indefinite', operation: 'create', input: { channelId: 'channel', expiresAt: 0 }, exists: true, muted: false },
	{ name: 'past', operation: 'create', input: { channelId: 'channel', expiresAt: now - 1 }, exists: true, muted: false },
	{ name: 'equal', operation: 'create', input: { channelId: 'channel', expiresAt: now }, exists: true, muted: false },
	{ name: 'future', operation: 'create', input: { channelId: 'channel', expiresAt: now + 1 }, exists: true, muted: false },
	{ name: 'missing before duplicate and expiry', operation: 'create', input: { channelId: 'channel', expiresAt: now }, exists: false, muted: true },
	{ name: 'duplicate before expiry', operation: 'create', input: { channelId: 'channel', expiresAt: now }, exists: true, muted: true },
	{ name: 'delete existing', operation: 'delete', input: { channelId: 'channel' }, exists: true, muted: true },
	{ name: 'delete absent', operation: 'delete', input: { channelId: 'channel' }, exists: true, muted: false },
	{ name: 'delete unknown before missing mute', operation: 'delete', input: { channelId: 'channel' }, exists: false, muted: false },
] as const;
for (const item of cases) {
	test(`literal fixed endpoint matches state/error/events: ${item.name}`, async () => {
		async function run(source: boolean) {
			const writes: object[] = [];
			const events: object[] = [];
			let error: object | null = null;
			const insert = async (row: object) => {
				writes.push(row);
			};
			const remove = async (userId: string, channelId: string) => {
				writes.push({ delete: { userId, channelId } });
			};
			const publish = (type: string, body: object) => {
				events.push({ type, body });
			};
			try {
				if (source) {
					await channelMuteEndpoint(item.operation, {
						channelsRepository: { findOneBy: async () => item.exists ? { id: 'channel' } : null },
						channelMutingService: { isMuted: async () => item.muted,
							mute: async (row: {
								requestUserId: string;
								targetChannelId: string;
								expiresAt: Date | null;
							}) => {
								await insert({ id: 'new', userId: row.requestUserId, channelId: row.targetChannelId, expiresAt: row.expiresAt });
								publish('muteChannel', { userId: row.requestUserId, channelId: row.targetChannelId });
							},
							unmute: async (row: {
								requestUserId: string;
								targetChannelId: string;
							}) => {
								await remove(row.requestUserId, row.targetChannelId);
								publish('unmuteChannel', { userId: row.requestUserId, channelId: row.targetChannelId });
							},
						},
					}, now)(item.input, { id: 'alice' });
				} else {
					await createChannelMuting({
						readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false, movedToUri: null }),
						channelExists: async () => item.exists, isMuted: async () => item.muted,
						insert, delete: remove, publish, newId: () => 'new',
					}).execute(item.operation, createAccessRequest({ requireCredential: true, kind: 'write:channels' }, { userId: 'alice', native: true }), item.input, () => now);
				}
			} catch (caught) {
				const value = caught as Error & {
					code: string;
					id: string;
				};
				error = { code: value.code, id: value.id, message: value.message };
			}
			return { writes, events, error };
		}

		expect(await run(false)).toEqual(await run(true));
	});
}
test('expiry validation samples the clock after awaiting cache state', async () => {
	let clock = now;
	const rows: object[] = [];
	const application = createChannelMuting({
		readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false, movedToUri: null }),
		channelExists: async () => true,
		isMuted: async () => {
			clock += 10;
			return false;
		},
		insert: async (row) => {
			rows.push(row);
		}, delete: async () => { }, publish: () => { }, newId: () => 'new',
	});
	await expect(application.execute('create', createAccessRequest({ requireCredential: true }, { native: true, userId: 'alice' }), { channelId: 'channel', expiresAt: now + 5 }, () => clock)).rejects.toMatchObject({ code: 'EXPIRES_AT_IS_PAST' });
	expect(rows).toEqual([]);
});
test('closing drains accepted expiry storage and detached refresh while erase itself ends after deletion', async () => {
	let releaseStorage!: (ids: string[]) => void;
	let releaseRead!: (ids: Set<string>) => void;
	const storage = new Promise<string[]>(resolve => {
		releaseStorage = resolve;
	});
	const read = new Promise<Set<string>>(resolve => {
		releaseRead = resolve;
	});
	const redisValues = new Map<string, string>();
	const errors: unknown[] = [];
	const cache = createChannelMuteCache({
		redis: { get: async (key) => redisValues.get(key) ?? null, set: async (key, value) => {
			redisValues.set(key, value);
			return 'OK';
		}, del: async (key) => Number(redisValues.delete(key)) },
		read: async () => read, events: { register: () => () => { } }, onError: error => errors.push(error),
	});
	const runtime = createChannelMuteRuntime({
		store: { readActor: async () => ({ isSuspended: false, movedToUri: null, isModerator: false, isAdministrator: false }), channelExists: async () => true, insert: async () => { }, delete: async () => { }, read: async () => read, eraseExpired: async () => storage },
		cache, id: 'aidx', publish: async () => { }, onError: error => {
			errors.push(error);
		},
	});
	const erased = runtime.eraseExpired(now);
	let ended = false;
	const closed = runtime.close().then(() => {
		ended = true;
	});
	try {
		await Promise.resolve();
		expect(ended).toBe(false);
		releaseStorage(['alice']);
		await erased;
		expect(ended).toBe(false);
		releaseRead(new Set(['kept']));
		await closed;
		expect(redisValues.get('kvcache:channelMutingChannels:alice')).toBe('["kept"]');
		expect(errors).toEqual([]);
	} finally {
		releaseStorage([]);
		releaseRead(new Set());
		await runtime.close();
	}
});

test('a delayed refresh can refill after invalidation as in the literal fixed cache', async () => {
	async function observe(source: boolean) {
		const stored = new Map<string, string>();
		let release!: (value: Set<string>) => void;
		const read = new Promise<Set<string>>(resolve => {
			release = resolve; 
		});
		const redis = { get: async (key: string) => stored.get(key) ?? null, set: async (key: string, value: string) => {
			stored.set(key, value); 
		}, del: async (key: string) => {
			stored.delete(key); 
		} };
		const cache = source ? createPinnedChannelCache(redis, async () => read, () => now) : createChannelMuteCache({ redis, read: async () => read, events: { register: () => () => {} }, onError: () => {}, now: () => now });
		try {
			const refresh = cache.refresh('alice');
			await cache.delete('alice');
			const invalidated = await cache.get('alice');
			release(new Set(['old']));
			await refresh;
			return { invalidated, refilled: [...(await cache.get('alice'))!] };
		} finally {
			release(new Set());
			if ('close' in cache) {
				await cache.close();
			} else {
				cache.dispose();
			}
		}
	}

	const source = await observe(true);
	expect(source).toEqual({ invalidated: undefined, refilled: ['old'] });
	expect(await observe(false)).toEqual(source);
});
