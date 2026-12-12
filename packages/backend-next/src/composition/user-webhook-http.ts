/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createApiEndpoints } from '../http/api-endpoint.js';
import { evaluatePolicies, selectApplicableRoles } from '../modules/role/public.js';
import { createUserWebhookManagement, UserWebhookError } from '../modules/user-webhook/public.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { createUserWebhookStore } from '../platform/database/user-webhook-management.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createUserWebhookHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger' | 'publishInternalEvent'>, config: Pick<RuntimeConfig, 'id'>) {
	const { manager } = resources.dataSource;
	const ids = createIdCodec(config.id);
	const pending = new Set<Promise<void>>();
	const store = createUserWebhookStore(resources.dataSource, async (transaction, userId) => {
		const facts = await readRoleAuthorizationFacts(transaction, userId, ids.createdAtFromId);
		const roles = selectApplicableRoles(facts.roles, facts.assignments, facts.user, Date.now());
		return evaluatePolicies({ userId, roles, basePolicies: facts.instance.basePolicies, uploadLimitBytes: Infinity }).webhookLimit;
	});
	const application = createUserWebhookManagement({
		...store,
		newId: () => ids.newId(Date.now()),
		publish(type, row) {
			const work = Promise.resolve().then(() => resources.publishInternalEvent(type, row)).catch(() => {
				// Redis errors can include the command arguments and the webhook secret.
				try {
					resources.logger.error('user-webhook.publish-failed', { type, webhookId: row.id });
				} catch { /* The publication is separate from the committed request. */ }
			});
			pending.add(work);
			void work.then(() => pending.delete(work));
		},
	});

	return {
		app: createApiEndpoints({
			authenticate: createTokenAuthenticator(manager, resources.logger),
			logger: resources.logger,
			endpoints: (['create', 'delete', 'list', 'show', 'update'] as const).map(operation => ({
				name: `i/webhooks/${operation}`,
				access: { requireCredential: true, kind: operation === 'list' || operation === 'show' ? 'read:account' : 'write:account' },
				handle: (access, input) => application.execute(operation, access, input),
				errors: error => error instanceof UserWebhookError ? { code: error.code, id: error.id, message: error.message } : undefined,
			})),
		}),
		async idle() {
			await Promise.all(pending);
		},
	};
}
