/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createChannelFollowing } from '../../../src/modules/channel/follow.js';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import { pinnedChannelFollowing, pinnedChannelEndpoint } from '../../helpers/channel-follow-source.js';
import { createChannelFollowCache } from '../../../src/platform/channel-follow-cache.js';
import type { InternalEvent } from '../../../src/platform/internal-events.js';

const access = () =>
	createAccessRequest({ requireCredential: true, kind: 'write:channels' }, { userId: 'alice', native: true });

function setup() {
	const effects: unknown[] = [];
	let exists = true;
	let fail = false;
	const application = createChannelFollowing({
		readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false, movedToUri: null }),
		find: async () => (exists ? ({ id: 'channel' } as never) : null),
		insert: async () => {
			if (fail) {
				throw Error('storage unavailable');
			}
			effects.push('insert');
			return effects.filter((x) => x === 'insert').length === 1;
		},
		delete: async () => {
			if (fail) {
				throw Error('storage unavailable');
			}
			effects.push('delete');
		},
		publish: (type, body) => {
			effects.push({ type, body });
		},
		newId: () => 'new',
		list: async () => [],
		load: async () => ({ bannerUrl: null }),
		createdAtFromId: () => 0,
		idFromDate: () => 'date',
	});
	return {
		application,
		effects,
		missing: () => {
			exists = false;
		},
		fail: () => {
			fail = true;
		},
	};
}

test('insert precedes event, duplicate follow has no event, repeated unfollow still publishes', async () => {
	const { application, effects } = setup();
	await application.execute('follow', access(), { channelId: 'channel' }, 0);
	await expect(application.execute('follow', access(), { channelId: 'channel' }, 0)).rejects.toMatchObject({
		code: 'ALREADY_FOLLOWING',
	});
	await application.execute('unfollow', access(), { channelId: 'channel' }, 0);
	await application.execute('unfollow', access(), { channelId: 'channel' }, 0);
	expect(effects).toEqual([
		'insert',
		{ type: 'followChannel', body: { userId: 'alice', channelId: 'channel' } },
		'insert',
		'delete',
		{ type: 'unfollowChannel', body: { userId: 'alice', channelId: 'channel' } },
		'delete',
		{ type: 'unfollowChannel', body: { userId: 'alice', channelId: 'channel' } },
	]);
});

test.each(['follow', 'unfollow'] as const)('missing %s and failed write have no event', async (operation) => {
	const context = setup();
	context.missing();
	await expect(context.application.execute(operation, access(), { channelId: 'channel' }, 0)).rejects.toMatchObject({
		code: 'NO_SUCH_CHANNEL',
	});
	expect(context.effects).toEqual([]);
	const failure = setup();
	failure.fail();
	await expect(failure.application.execute(operation, access(), { channelId: 'channel' }, 0)).rejects.toThrow(
		'storage unavailable',
	);
	expect(failure.effects).toEqual([]);
});

for (const item of [
	{ operation: 'follow', exists: true, duplicate: false },
	{ operation: 'follow', exists: true, duplicate: true },
	{ operation: 'follow', exists: false, duplicate: true },
	{ operation: 'unfollow', exists: true, duplicate: false },
	{ operation: 'unfollow', exists: false, duplicate: false },
] as const) {
	test(`literal source state/error/event comparison ${JSON.stringify(item)}`, async () => {
		async function run(source: boolean) {
			const effects: unknown[] = [];
			const publish = (type: string, body: object) => {
				effects.push({ type, body });
			};
			const insert = async () => {
				if (item.duplicate) {
					throw Object.assign(Error('duplicate'), { code: '23505' });
				}
				effects.push('insert');
			};
			const remove = async () => {
				effects.push('delete');
			};
			let error: unknown;
			try {
				if (source) {
					const service = pinnedChannelFollowing({
						channelFollowingsRepository: { insert, delete: remove },
						idService: { gen: () => 'new' },
						globalEventService: { publishInternalEvent: publish },
					});
					await pinnedChannelEndpoint(item.operation, {
						channelsRepository: { findOneBy: async () => (item.exists ? { id: 'channel' } : null) },
						channelFollowingService: service,
					}).callback({ channelId: 'channel' }, { id: 'alice' });
				} else {
					const app = createChannelFollowing({
						readActor: async () => ({
							isSuspended: false,
							isModerator: false,
							isAdministrator: false,
							movedToUri: null,
						}),
						find: async () => (item.exists ? ({ id: 'channel' } as never) : null),
						insert: async () => {
							if (item.duplicate) {
								return false;
							}
							await insert();
							return true;
						},
						delete: remove,
						publish,
						newId: () => 'new',
						list: async () => [],
						load: async () => ({ bannerUrl: null }),
						createdAtFromId: () => 0,
						idFromDate: () => 'date',
					});
					await app.execute(item.operation, access(), { channelId: 'channel' }, 0);
				}
			} catch (caught) {
				const e = caught as Error & { code: string; id: string };
				error = { code: e.code, id: e.id, message: e.message };
			}
			return { effects, error };
		}

		expect(await run(false)).toEqual(await run(true));
	});
}

test('follow refresh and unfollow delete match literal source subscriber with 30m Redis and 1m memory', async () => {
	let receive!: (event: InternalEvent) => unknown;
	let clock = 0;
	let rows = new Set(['a']);
	const values = new Map<string, string>();
	const writes: unknown[] = [];
	const cache = createChannelFollowCache({
		redis: {
			get: async (key) => values.get(key) ?? null,
			set: async (key, value, mode, seconds) => {
				values.set(key, value);
				writes.push({ key, mode, seconds });
			},
			del: async (key) => {
				values.delete(key);
			},
		},
		events: {
			register: (handlers) => {
				receive = handlers.onInternal!;
				return () => {};
			},
		},
		read: async () => new Set(rows),
		now: () => clock,
		onError: (error) => {
			throw error;
		},
	});
	const sourceActions: unknown[] = [];
	const source = pinnedChannelFollowing({
		userFollowingChannelsCache: {
			refresh: (id: string) => {
				sourceActions.push(['refresh', id]);
			},
			delete: (id: string) => {
				sourceActions.push(['delete', id]);
			},
		},
	});
	try {
		expect(await cache.fetch('alice')).toEqual(new Set(['a']));
		rows = new Set(['a', 'b']);
		await source.onMessage(
			'topic',
			JSON.stringify({
				channel: 'internal',
				message: { type: 'followChannel', body: { userId: 'alice', channelId: 'b' } },
			}),
		);
		receive({ type: 'followChannel', body: { userId: 'alice', channelId: 'b' } });
		await Promise.resolve();
		await Promise.resolve();
		expect(await cache.fetch('alice')).toEqual(rows);
		expect(writes).toEqual([
			{ key: 'kvcache:userFollowingChannels:alice', mode: 'EX', seconds: 1800 },
			{ key: 'kvcache:userFollowingChannels:alice', mode: 'EX', seconds: 1800 },
		]);
		values.set('kvcache:userFollowingChannels:alice', '["redis"]');
		clock = 60001;
		expect(await cache.fetch('alice')).toEqual(new Set(['redis']));
		await source.onMessage(
			'topic',
			JSON.stringify({
				channel: 'internal',
				message: { type: 'unfollowChannel', body: { userId: 'alice', channelId: 'b' } },
			}),
		);
		receive({ type: 'unfollowChannel', body: { userId: 'alice', channelId: 'b' } });
		await Promise.resolve();
		expect(values.has('kvcache:userFollowingChannels:alice')).toBe(false);
		expect(sourceActions).toEqual([
			['refresh', 'alice'],
			['delete', 'alice'],
		]);
	} finally {
		await cache.close();
	}
	await expect(cache.fetch('alice')).rejects.toThrow('closed');
});

test('Redis read errors reject without DB fallback; close drains a started refresh and unregisters', async () => {
	let receive!: (event: InternalEvent) => unknown;
	let unregistered = false;
	let reads = 0;
	let release!: (value: Set<string>) => void;
	const pending = new Promise<Set<string>>((resolve) => {
		release = resolve;
	});
	const cache = createChannelFollowCache({
		redis: {
			get: async () => {
				throw Error('Redis unavailable');
			},
			set: async () => {},
			del: async () => {},
		},
		events: {
			register: (handlers) => {
				receive = handlers.onInternal!;
				return () => {
					unregistered = true;
				};
			},
		},
		read: async () => {
			reads++;
			return pending;
		},
		onError: () => {},
	});
	await expect(cache.fetch('alice')).rejects.toThrow('Redis unavailable');
	expect(reads).toBe(0);
	receive({ type: 'followChannel', body: { userId: 'alice', channelId: 'channel' } });
	let closed = false;
	const closing = cache.close().then(() => {
		closed = true;
	});
	await Promise.resolve();
	expect(closed).toBe(false);
	expect(unregistered).toBe(true);
	release(new Set(['channel']));
	await closing;
	expect(closed).toBe(true);
});
