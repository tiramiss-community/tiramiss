/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createAccessRequest } from '../../src/modules/access/public.js';
import { createUserMuting } from '../../src/modules/user-mute/public.js';
import { createUserMuteRuntime } from '../../src/composition/user-mute.js';
import { createUserMuteCache } from '../../src/platform/user-mute-cache.js';
import { userMuteEndpoint } from '../helpers/user-mute-source.js';
const now = 1700000000000;
for (const kind of ['mute', 'renote-mute'] as const) {
	for (const operation of ['create', 'delete'] as const) {
		for (const scenario of ['new', 'self', 'unknown', 'existing', 'past', 'equal', 'zero', 'future'] as const) {
			test(`literal source ${kind}/${operation}: ${scenario}`, async () => {
				async function run(source: boolean) {
					const writes: object[] = [];
					const id = scenario === 'self' ? 'alice' : 'bob';
					const exists = scenario !== 'unknown';
					const row = scenario === 'existing' ? { id: 'row', muterId: 'alice', muteeId: 'bob' } : null;
					const input = {
						userId: id,
						...(['past', 'equal', 'zero', 'future'].includes(scenario)
							? { expiresAt: scenario === 'zero' ? 0 : now + (scenario === 'past' ? -1 : scenario === 'future' ? 1 : 0) }
							: {}),
					};
					let error: object | null = null;
					const insert = async (_user: object, _target: object, expiresAt?: Date | null) => {
						writes.push({ insert: kind === 'mute' ? expiresAt : undefined });
					};
					try {
						if (source) {
							await userMuteEndpoint(
								`${kind}-${operation}`,
								{
									getterService: {
										getUser: async () => {
											if (!exists) {
												throw Object.assign(new Error('No such user'), { id: '15348ddd-432d-49c2-8a5a-8069753becff' });
											}
											return { id };
										},
									},
									[kind === 'mute' ? 'mutingsRepository' : 'renoteMutingsRepository']: {
										exists: async () => row !== null,
										findOneBy: async () => row,
									},
									[kind === 'mute' ? 'userMutingService' : 'userRenoteMutingService']: {
										mute: insert,
										unmute: async (rows: object[]) => {
											writes.push({ delete: rows });
										},
									},
								},
								now,
							)(input, { id: 'alice' });
						} else {
							await createUserMuting({
								readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false, movedToUri: null }),
								userExists: async () => exists,
								find: async () => row,
								limit: async () => {},
								insert: async (_kind, value) => insert({}, {}, value.expiresAt),
								remove: async (_kind, rows) => {
									writes.push({ delete: rows });
								},
								refresh: async () => {},
								newId: () => 'new',
							}).execute(
								kind,
								operation,
								createAccessRequest({ requireCredential: true, kind: 'write:mutes' }, { userId: 'alice', native: true }),
								input,
								() => now,
							);
						}
					} catch (caught) {
						const value = caught as Error & { code: string; id: string };
						error = { code: value.code, id: value.id, message: value.message };
					}
					return { writes, error };
				}

				expect(await run(false)).toEqual(await run(true));
			});
		}
	}
}
test('normal refresh is detached, renote refresh is awaited and save failure never refreshes', async () => {
	let release!: () => void;
	const blocked = new Promise<void>((resolve) => {
		release = resolve;
	});
	const refresh = vi.fn(async () => blocked);
	const insert = vi.fn(async () => {});
	const application = createUserMuting({
		readActor: async () => ({ isSuspended: false, movedToUri: null, isModerator: false, isAdministrator: false }),
		userExists: async () => true,
		find: async () => null,
		limit: async () => {},
		insert,
		remove: async () => {},
		refresh,
		newId: () => 'new',
	});
	const access = () => createAccessRequest({ requireCredential: true }, { native: true, userId: 'alice' });
	await application.execute('mute', 'create', access(), { userId: 'bob' }, () => now);
	let finished = false;
	const renote = application
		.execute('renote-mute', 'create', access(), { userId: 'bob' }, () => now)
		.then(() => {
			finished = true;
		});
	await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
	expect(finished).toBe(false);
	release();
	await renote;
	insert.mockRejectedValueOnce(new Error('storage failed'));
	await expect(application.execute('mute', 'create', access(), { userId: 'bob' }, () => now)).rejects.toThrow('storage failed');
	expect(refresh).toHaveBeenCalledTimes(2);
});

test('suspension and moved checks precede scope/input; moved users may delete', async () => {
	let facts = { isSuspended: false, movedToUri: 'https://moved.test', isModerator: false, isAdministrator: false };
	const application = createUserMuting({
		readActor: async () => facts,
		userExists: async () => true,
		find: async () => ({ id: 'row', muterId: 'alice', muteeId: 'bob' }),
		insert: async () => {},
		remove: async () => {},
		refresh: async () => {},
		limit: async () => {},
		newId: () => 'new',
	});
	const access = () =>
		createAccessRequest(
			{ requireCredential: true, kind: 'write:mutes' },
			{ userId: 'alice', native: false, permissions: new Set<string>() },
		);
	await expect(application.execute('mute', 'create', access(), {}, () => now)).rejects.toMatchObject({ code: 'YOUR_ACCOUNT_MOVED' });
	facts = { ...facts, isSuspended: true };
	await expect(application.execute('mute', 'create', access(), {}, () => now)).rejects.toMatchObject({ reason: 'YOUR_ACCOUNT_SUSPENDED' });
	facts = { ...facts, isSuspended: false };
	await application.execute(
		'mute',
		'delete',
		createAccessRequest({ requireCredential: true }, { userId: 'alice', native: true }),
		{ userId: 'bob' },
		() => now,
	);
});

test('resource shutdown drains accepted expiry storage and its detached refresh, then rejects new writes', async () => {
	let releaseStorage!: (rows: { id: string; muterId: string; muteeId: string }[]) => void;
	let releaseRefresh!: (value: Set<string>) => void;
	const rows = new Promise<{ id: string; muterId: string; muteeId: string }[]>((resolve) => {
		releaseStorage = resolve;
	});
	const refreshed = new Promise<Set<string>>((resolve) => {
		releaseRefresh = resolve;
	});
	const cache = createUserMuteCache({
		namespace: 'userMutings',
		redis: { get: async () => null, set: async () => {}, del: async () => {} },
		read: async () => refreshed,
	});
	const remove = vi.fn(async () => {});
	const runtime = createUserMuteRuntime({
		store: {
			readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false, movedToUri: null }),
			userExists: async () => true,
			find: async () => null,
			insert: async () => {},
			remove,
			read: async () => new Set(),
			expired: async () => rows,
		},
		muted: cache,
		renoteMuted: cache,
		limit: async () => {},
		newId: () => 'new',
		onError: () => {},
	});
	const expiry = runtime.eraseExpired(now);
	let closed = false;
	const close = runtime.close().then(() => {
		closed = true;
	});
	await Promise.resolve();
	expect(closed).toBe(false);
	releaseStorage([{ id: 'row', muterId: 'alice', muteeId: 'bob' }]);
	await expiry;
	expect(remove).toHaveBeenCalledOnce();
	expect(closed).toBe(false);
	releaseRefresh(new Set());
	await close;
	await expect(runtime.eraseExpired(now)).rejects.toThrow('closed');
	await expect(
		runtime.execute(
			'mute',
			'create',
			createAccessRequest({ requireCredential: true }, { native: true, userId: 'alice' }),
			{ userId: 'bob' },
			() => now,
		),
	).rejects.toThrow('closed');
});
