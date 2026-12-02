/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createAdminInvites } from '../modules/invite/admin.js';
import { InviteError } from '../modules/invite/public.js';
import { generateInviteCode } from '../platform/invite-code.js';
import { roleAccessFacts } from '../modules/role/public.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createInviteStore } from '../platform/database/invites.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { appendModerationLog } from '../platform/database/moderation-log.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createAdminInvitesHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger'>, config: Pick<RuntimeConfig, 'id' | 'url'>) {
	const { manager } = resources.dataSource;
	const ids = createIdCodec(config.id);
	const pending = new Set<Promise<unknown>>();
	const store = createInviteStore(resources.dataSource, { url: config.url, createdAtFromId: ids.createdAtFromId });
	const application = createAdminInvites({
		...store,
		insert(row) {
			const task = store.insert(row);
			pending.add(task);
			void task.then(() => pending.delete(task), () => pending.delete(task));
			return task;
		},
		...ids, generateCode: generateInviteCode, now: () => Date.now(),
		async readActor(userId, atMs) {
			return roleAccessFacts(userId, await readRoleAuthorizationFacts(manager, userId, ids.createdAtFromId), atMs);
		},
		audit(entry) {
			// Source audit is non-waiting; failure cannot undo the saved invitation.
			const task = Promise.resolve().then(() => appendModerationLog(manager, entry, ids.newId)).then(() => {}, error => {
				try {
					resources.logger.error('invite.audit-failed', { error });
				} catch { /* Diagnostics cannot change saved state. */ }
			});
			pending.add(task);
			void task.then(() => pending.delete(task));
		},
	});
	const app = createApiEndpoints({
		authenticate: createTokenAuthenticator(manager, resources.logger), logger: resources.logger,
		endpoints: (['create', 'list'] as const).map(operation => ({
			name: `admin/invite/${operation}`,
			access: { requireCredential: true, requireModerator: true, kind: `${operation === 'list' ? 'read' : 'write'}:admin:invite-codes` },
			handle: (access, input) => application.execute(operation, access, input, Date.now()),
			errors: error => error instanceof InviteError ? { message: error.message, code: error.code, id: error.id } : undefined,
		})),
	});
	return { app, async idle() {
		while (pending.size > 0) {
			await Promise.allSettled([...pending]);
		}
	} };
}
