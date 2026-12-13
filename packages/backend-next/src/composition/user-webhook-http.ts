/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createApiEndpoints } from '../http/api-endpoint.js';
import { evaluatePolicies, selectApplicableRoles } from '../modules/role/public.js';
import { createUserWebhookManagement, UserWebhookError } from '../modules/user-webhook/public.js';
import { createUserWebhookTest } from '../modules/user-webhook/test-delivery.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { createUserWebhookStore } from '../platform/database/user-webhook-management.js';
import { createApiRateLimiter } from '../platform/api-rate-limit.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { ApiEndpoint } from '../http/api-endpoint.js';
import type { ApiRateLimitInfo } from '../platform/api-rate-limit.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

class UserWebhookRateExceeded extends Error {
	constructor(readonly info: ApiRateLimitInfo) {
		super('Rate limit exceeded. Please try again later.');
	}
}

export function createUserWebhookHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger' | 'redis' | 'publishInternalEvent' | 'enqueueUserWebhookTest'>, config: Pick<RuntimeConfig, 'id'>) {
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

	const consume = createApiRateLimiter(resources.redis);
	const testDelivery = createUserWebhookTest({
		find: store.find,
		clock: Date.now,
		async readActor(userId) {
			const facts = await readRoleAuthorizationFacts(manager, userId, ids.createdAtFromId);
			const roles = selectApplicableRoles(facts.roles, facts.assignments, facts.user, Date.now());
			const { rateLimitFactor } = evaluatePolicies({ userId, roles, basePolicies: facts.instance.basePolicies, uploadLimitBytes: Infinity });
			const exceeded = await consume({ key: 'i/webhooks/test', duration: 900000, max: 60 }, userId, rateLimitFactor);
			if (exceeded) {
				throw new UserWebhookRateExceeded(exceeded);
			}
			return { isSuspended: facts.user.isSuspended, isModerator: false, isAdministrator: false };
		},
		startDelivery(target, event) {
			const work = resources.enqueueUserWebhookTest(target, event, 1).catch(() => {
				try {
					resources.logger.error('user-webhook.test-enqueue-failed', { webhookId: target.id, type: event.type });
				} catch { /* Diagnostics run independently of the response. */ }
			});
			pending.add(work);
			void work.then(() => pending.delete(work));
		},
	});

	return {
		app: createApiEndpoints({
			authenticate: createTokenAuthenticator(manager, resources.logger),
			logger: resources.logger,
			endpoints: [...(['create', 'delete', 'list', 'show', 'update'] as const).map<ApiEndpoint>(operation => ({
				name: `i/webhooks/${operation}`,
				access: { requireCredential: true, kind: operation === 'list' || operation === 'show' ? 'read:account' : 'write:account' },
				handle: (access, input) => application.execute(operation, access, input),
				errors: error => error instanceof UserWebhookError ? { code: error.code, id: error.id, message: error.message } : undefined,
			})), {
				name: 'i/webhooks/test',
				access: { requireCredential: true, secure: true, kind: 'read:account' },
				handle: testDelivery,
				errors(error) {
					if (error instanceof UserWebhookError) {
						return { code: error.code, id: error.id, message: error.message };
					}
					if (error instanceof UserWebhookRateExceeded) {
						return { code: 'RATE_LIMIT_EXCEEDED', id: 'd5826d14-3982-4d2e-8011-b9e9f02499ef', message: error.message, status: 429, info: error.info };
					}
				},
			}],
		}),
		async idle() {
			await Promise.all(pending);
		},
	};
}
