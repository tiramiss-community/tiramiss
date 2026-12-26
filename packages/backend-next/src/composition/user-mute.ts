/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createUserMuting, UserMuteError } from '../modules/user-mute/public.js';
import { createUserMuteStore } from '../platform/database/user-mute.js';
import { createUserMuteCache } from '../platform/user-mute-cache.js';
import { createIdCodec } from '../platform/id-codec.js';
import { createApiRateLimiter } from '../platform/api-rate-limit.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { evaluatePolicies, selectApplicableRoles } from '../modules/role/public.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { ipRateActor } from './flash-http.js';
import type { DataSource } from 'typeorm';
import type { Redis } from 'ioredis';
import type { Logger } from '../application/logger.js';
import type { MuteKind } from '../modules/user-mute/public.js';
import type { RuntimeConfig } from '../config/types.js';
import type { RuntimeResources } from './create-runtime.js';
export function createUserMuteHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger' | 'userMuting'>) {
	return createApiEndpoints({
		authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger),
		logger: resources.logger,
		endpoints: (['mute', 'renote-mute'] as const).flatMap((kind) =>
			(['create', 'delete'] as const).map((operation) => ({
				name: `${kind}/${operation}`,
				access: { requireCredential: true, kind: 'write:mutes' },
				limitGuest: operation === 'create' ? (ip) => resources.userMuting.limitGuest(kind, ip) : undefined,
				handle: (access, raw) => resources.userMuting.execute(kind, operation, access, raw, Date.now),
				errors: (error) =>
					error instanceof UserMuteError
						? {
								code: error.code,
								id: error.id,
								message: error.message,
								...(error.code === 'YOUR_ACCOUNT_MOVED' ? { kind: 'permission' as const } : {}),
								...(error.code === 'RATE_LIMIT_EXCEEDED' ? { status: 429, info: error.info } : {}),
							}
						: undefined,
			})),
		),
	});
}
export function createUserMuteRuntime(options: {
	store: ReturnType<typeof createUserMuteStore>;
	muted: ReturnType<typeof createUserMuteCache>;
	renoteMuted: ReturnType<typeof createUserMuteCache>;
	newId(): string;
	limit(kind: MuteKind, userId: string): Promise<void>;
	onError(error: unknown): void;
}) {
	const pending = new Set<Promise<unknown>>();
	let closed = false;
	let closing: Promise<void> | undefined;

	function track<T>(work: Promise<T>): Promise<T> {
		pending.add(work);
		void work.then(
			() => pending.delete(work),
			() => pending.delete(work),
		);
		return work;
	}

	const refresh = (kind: MuteKind, userId: string): Promise<void> => {
		const work = (kind === 'mute' ? options.muted : options.renoteMuted).refresh(userId);
		return track(
			kind === 'renote-mute'
				? work
				: work.catch((error) => {
						try {
							options.onError(error);
						} catch {
							/* Detached refresh diagnostics cannot reject the saved mutation. */
						}
					}),
		);
	};
	const application = createUserMuting({ ...options.store, refresh, newId: options.newId, limit: options.limit });

	async function idle() {
		while (pending.size > 0) {
			await Promise.allSettled([...pending]);
		}
	}

	return {
		muted: options.muted,
		renoteMuted: options.renoteMuted,
		idle,
		execute(...args: Parameters<typeof application.execute>) {
			if (closed) {
				return Promise.reject(new Error('User muting is closed'));
			}
			return track(application.execute(...args));
		},
		eraseExpired(now: number): Promise<void> {
			if (closed) {
				return Promise.reject(new Error('User muting is closed'));
			}
			return track(
				(async () => {
					const rows = await options.store.expired(now);
					await options.store.remove('mute', rows);
					for (const id of new Set(rows.map((row) => row.muterId))) {
						void refresh('mute', id);
					}
				})(),
			);
		},
		close(): Promise<void> {
			if (!closing) {
				closed = true;
				closing = idle()
					.then(() => Promise.all([options.muted.close(), options.renoteMuted.close()]))
					.then(() => {});
			}
			return closing;
		},
	};
}
export function openUserMuting(resources: { dataSource: DataSource; redis: Redis; logger: Logger }, config: RuntimeConfig) {
	const store = createUserMuteStore(resources.dataSource.manager);
	const cache = (kind: MuteKind) =>
		createUserMuteCache({
			redis: resources.redis,
			namespace: kind === 'mute' ? 'userMutings' : 'renoteMutings',
			read: (userId) => store.read(kind, userId),
		});
	const ids = createIdCodec(config.id);
	const consume = createApiRateLimiter(resources.redis);
	const runtime = createUserMuteRuntime({
		store,
		muted: cache('mute'),
		renoteMuted: cache('renote-mute'),
		newId: () => ids.newId(Date.now()),
		onError: (error) => resources.logger.error('user-mute.cache-refresh-failed', { error }),
		async limit(kind, userId) {
			const facts = await readRoleAuthorizationFacts(resources.dataSource.manager, userId, ids.createdAtFromId);
			const roles = selectApplicableRoles(facts.roles, facts.assignments, facts.user, Date.now());
			const factor = evaluatePolicies({ userId, roles, basePolicies: facts.instance.basePolicies, uploadLimitBytes: 0 }).rateLimitFactor;
			const exceeded = await consume({ key: `${kind}/create`, duration: 3600000, max: 20 }, userId, factor);
			if (exceeded) {
				throw new UserMuteError(
					'RATE_LIMIT_EXCEEDED',
					'd5826d14-3982-4d2e-8011-b9e9f02499ef',
					'Rate limit exceeded. Please try again later.',
					exceeded,
				);
			}
		},
	});
	return {
		...runtime,
		async limitGuest(kind: MuteKind, ip: string | undefined) {
			if (ip === undefined || config.enableIpRateLimit === false) {
				return;
			}
			const exceeded = await consume({ key: `${kind}/create`, duration: 3600000, max: 20 }, ipRateActor(ip), 1);
			if (exceeded) {
				throw new UserMuteError(
					'RATE_LIMIT_EXCEEDED',
					'd5826d14-3982-4d2e-8011-b9e9f02499ef',
					'Rate limit exceeded. Please try again later.',
					exceeded,
				);
			}
		},
	};
}
