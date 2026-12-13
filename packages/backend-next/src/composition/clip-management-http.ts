/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiUser } from 'backend-upstream/entities';
import { createApiRateLimiter } from '../platform/api-rate-limit.js';
import { createClipMembershipStore } from '../platform/database/clip-membership.js';
import { createClipReadStore } from '../platform/database/clip-read.js';
import { createClipRead } from '../modules/clip/read.js';
import { ClipMembershipError, createClipMembership } from '../modules/clip/membership.js';
import { ClipError, createClipManagement } from '../modules/clip/public.js';
import { createClipUpdates } from '../modules/clip/updates.js';
import { evaluatePolicies, selectApplicableRoles } from '../modules/role/public.js';
import { createClipManagementStore } from '../platform/database/clip-management.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createIdCodec } from '../platform/id-codec.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { ipRateActor } from './flash-http.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createClipManagementHttp(resources: Pick<RuntimeResources, 'dataSource' | 'postingStream' | 'logger' | 'redis' | 'reactionsRedis' | 'meta' | 'actorEmojis'>, config: RuntimeConfig) {
	const { manager } = resources.dataSource;
	const ids = createIdCodec(config.id);
	const pending = new Set<Promise<void>>();

	function start(task: Promise<void>, event: string) {
		const settled = task.catch(error => {
			try {
				resources.logger.error(event, { error });
			} catch { /* Diagnostics cannot change saved state. */ }
		});
		pending.add(settled);
		void settled.then(() => pending.delete(settled));
	}

	const updates = createClipUpdates((id, type) => {
		start(resources.postingStream.clip(id, type), 'clip.publish-failed');
	});

	async function readActor(id: string) {
		const user = await manager.getRepository(MiUser).findOneByOrFail({ id });
		return { isSuspended: user.isSuspended, isModerator: false, isAdministrator: false, movedToUri: user.movedToUri };
	}

	async function readPolicies(userId: string) {
		const facts = await readRoleAuthorizationFacts(manager, userId, ids.createdAtFromId);
		return evaluatePolicies({ userId, roles: selectApplicableRoles(facts.roles, facts.assignments, facts.user, Date.now()), basePolicies: facts.instance.basePolicies, uploadLimitBytes: Infinity });
	}

	const media = { url: config.url, ...config.noteMedia, createdAtFromId: ids.createdAtFromId };
	const store = createClipManagementStore(resources.dataSource, media);
	const reads = createClipRead({
		...createClipReadStore(manager, resources.reactionsRedis, media, () => resources.meta.fetch(), resources.actorEmojis),
		...ids, now: Date.now, readActor, find: store.find, loadMany: store.loadMany,
	}, ids.newId);
	const membershipStore = createClipMembershipStore(manager);
	const consume = createApiRateLimiter(resources.redis);

	async function limit(userId: string, factor: number) {
		const info = await consume({ key: 'clips/add-note', duration: 3600000, max: 20 }, userId, factor);
		if (info) {
			throw new ClipMembershipError('RATE_LIMIT_EXCEEDED', 'd5826d14-3982-4d2e-8011-b9e9f02499ef', 'Rate limit exceeded. Please try again later.', info);
		}
	}

	const membership = createClipMembership({
		...membershipStore, ...ids, now: Date.now, find: store.find, readActor, updated: updates.updated,
		readLimit: async userId => (await readPolicies(userId)).noteEachClipsLimit,
		limit: async userId => limit(userId, (await readPolicies(userId)).rateLimitFactor),
		touch(id, now) {
			start(membershipStore.touch(id, now), 'clip.last-clipped-failed');
		},
		adjustCount(id, delta) {
			start(membershipStore.adjustCount(id, delta), 'clip.count-failed');
		},
	});
	const application = createClipManagement({
		...store, ...ids, now: Date.now,
		updated: updates.updated, deleted: updates.deleted,
		readActor,
		readLimit: async userId => (await readPolicies(userId)).clipLimit,
	});
	return {
		app: createApiEndpoints({
			authenticate: createTokenAuthenticator(manager, resources.logger), logger: resources.logger,
			endpoints: [...(['create', 'update', 'delete', 'show'] as const).map(operation => ({
				name: `clips/${operation}`, access: { requireCredential: operation !== 'show', kind: operation === 'show' ? 'read:account' : 'write:account' },
				handle: (access: Parameters<typeof application.execute>[1], input: unknown) => application.execute(operation, access, input),
				errors: (error: unknown) => error instanceof ClipError ? { code: error.code, id: error.id, message: error.message, kind: error.code === 'YOUR_ACCOUNT_MOVED' ? 'permission' as const : 'client' as const } : undefined,
			})), ...(['add-note', 'remove-note', 'favorite', 'unfavorite'] as const).map(operation => ({
				name: `clips/${operation}`,
				limitGuest: operation === 'add-note' ? async (ip: string | undefined) => {
					if (ip !== undefined && config.enableIpRateLimit !== false) {
						await limit(ipRateActor(ip), 1);
					}
				} : undefined,
				access: { requireCredential: true, kind: operation === 'favorite' || operation === 'unfavorite' ? 'write:clip-favorite' : 'write:account' },
				handle: (access: Parameters<typeof membership.execute>[1], input: unknown) => membership.execute(operation, access, input),
				errors: (error: unknown) => error instanceof ClipMembershipError ? { code: error.code, id: error.id, message: error.message, kind: error.code === 'YOUR_ACCOUNT_MOVED' ? 'permission' as const : 'client' as const, ...(error.info ? { info: error.info } : {}), ...(error.code === 'RATE_LIMIT_EXCEEDED' ? { status: 429 } : {}) } : undefined,
			})), ...([
				{ name: 'clips/list', access: { requireCredential: true, kind: 'read:account' }, handle: reads.owned },
				{ name: 'clips/my-favorites', access: { requireCredential: true, kind: 'read:clip-favorite' }, handle: reads.favorites },
				{ name: 'clips/notes', access: { kind: 'read:account' }, handle: reads.notes },
				{ name: 'notes/clips', access: {}, handle: reads.byNote },
				{ name: 'users/clips', access: {}, handle: reads.byUser },
			]).map(endpoint => ({
				...endpoint,
				errors: (error: unknown) => error instanceof ClipError ? { code: error.code, id: error.id, message: error.message } : undefined,
			}))],
		}),
		async idle() {
			updates.close();
			while (pending.size) {
				await Promise.all([...pending]);
			}
		},
	};
}
