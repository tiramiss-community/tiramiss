/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createAdAdmin, AdNotFound } from '../modules/ad/admin.js';
import { roleAccessFacts } from '../modules/role/public.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createAdAdminStore } from '../platform/database/ad-admin.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { appendModerationLog } from '../platform/database/moderation-log.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createAdAdminHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger'>, config: Pick<RuntimeConfig, 'id'>) {
	const { manager } = resources.dataSource;
	const ids = createIdCodec(config.id);
	const pending = new Set<Promise<void>>();
	const application = createAdAdmin({
		...createAdAdminStore(manager, ids.newId), newId: ids.newId,
		async readActor(userId, atMs) {
			return roleAccessFacts(userId, await readRoleAuthorizationFacts(manager, userId, ids.createdAtFromId), atMs);
		},
		audit(entry) {
			// Source audit is non-waiting; failure cannot undo the saved advertisement.
			const task = Promise.resolve().then(() => appendModerationLog(manager, entry, ids.newId)).then(() => {}, error => {
				try {
					resources.logger.error('ad.audit-failed', { error });
				} catch { /* Diagnostics cannot change saved state. */ }
			});
			pending.add(task);
			void task.then(() => pending.delete(task));
		},
	});
	const app = createApiEndpoints({
		authenticate: createTokenAuthenticator(manager, resources.logger), logger: resources.logger,
		endpoints: (['create', 'update', 'delete', 'list'] as const).map(operation => ({
			name: `admin/ad/${operation}`,
			access: { requireCredential: true, requireModerator: true, kind: `${operation === 'list' ? 'read' : 'write'}:admin:ad` },
			handle: (access, input) => application[operation](access, input, Date.now()),
			errors: error => error instanceof AdNotFound ? {
				message: error.message, code: 'NO_SUCH_AD', id: operation === 'update' ? 'b7aa1727-1354-47bc-a182-3a9c3973d300' : 'ccac9863-3a03-416e-b899-8a64041118b1',
			} : undefined,
		})),
	});
	return { app, async idle() {
		while (pending.size > 0) {
			await Promise.all([...pending]);
		}
	} };
}
