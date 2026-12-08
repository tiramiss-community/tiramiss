/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiUser } from 'backend-upstream/entities';
import { ClipError, createClipManagement } from '../modules/clip/public.js';
import { createClipUpdates } from '../modules/clip/updates.js';
import { evaluatePolicies, selectApplicableRoles } from '../modules/role/public.js';
import { createClipManagementStore } from '../platform/database/clip-management.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createIdCodec } from '../platform/id-codec.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createClipManagementHttp(resources: Pick<RuntimeResources, 'dataSource' | 'redis' | 'logger'>, config: RuntimeConfig) {
	const { manager } = resources.dataSource;
	const ids = createIdCodec(config.id);
	const pending = new Set<Promise<void>>();
	const updates = createClipUpdates((id, type) => {
		const task = resources.redis.publish(new URL(config.url).host, JSON.stringify({ channel: `clipStream:${id}`, message: { type, body: null } })).then(() => {}, error => {
			try {
				resources.logger.error('clip.publish-failed', { error });
			} catch { /* Diagnostics cannot change saved state. */ }
		});
		pending.add(task);
		void task.then(() => pending.delete(task));
	});
	const application = createClipManagement({
		...createClipManagementStore(resources.dataSource, { url: config.url, ...config.noteMedia, createdAtFromId: ids.createdAtFromId }), ...ids, now: Date.now,
		updated: updates.updated, deleted: updates.deleted,
		async readActor(id) {
			const user = await manager.getRepository(MiUser).findOneByOrFail({ id });
			return { isSuspended: user.isSuspended, isModerator: false, isAdministrator: false, movedToUri: user.movedToUri };
		},
		async readLimit(userId) {
			const facts = await readRoleAuthorizationFacts(manager, userId, ids.createdAtFromId);
			return evaluatePolicies({ userId, roles: selectApplicableRoles(facts.roles, facts.assignments, facts.user, Date.now()), basePolicies: facts.instance.basePolicies, uploadLimitBytes: Infinity }).clipLimit;
		},
	});
	return {
		app: createApiEndpoints({
			authenticate: createTokenAuthenticator(manager, resources.logger), logger: resources.logger,
			endpoints: (['create', 'update', 'delete', 'show'] as const).map(operation => ({
				name: `clips/${operation}`, access: { requireCredential: operation !== 'show', kind: operation === 'show' ? 'read:account' : 'write:account' },
				handle: (access, input) => application.execute(operation, access, input),
				errors: error => error instanceof ClipError ? { code: error.code, id: error.id, message: error.message, kind: error.code === 'YOUR_ACCOUNT_MOVED' ? 'permission' : 'client' } : undefined,
			})),
		}),
		async idle() {
			updates.close();
			while (pending.size) {
				await Promise.all([...pending]);
			}
		},
	};
}
