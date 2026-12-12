/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createApiEndpoints } from '../http/api-endpoint.js';
import { createSystemWebhookManagement, createSystemWebhookTest, NoSuchSystemWebhook, NoSuchSystemWebhookForTest } from '../modules/system-webhook/public.js';
import { evaluatePolicies, roleAccessFacts, selectApplicableRoles } from '../modules/role/public.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { appendModerationLog } from '../platform/database/moderation-log.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { createSystemWebhookStore } from '../platform/database/system-webhooks.js';
import { createApiRateLimiter } from '../platform/api-rate-limit.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { ApiEndpoint } from '../http/api-endpoint.js';
import type { ApiRateLimitInfo } from '../platform/api-rate-limit.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

class SystemWebhookRateExceeded extends Error {
	constructor(readonly info: ApiRateLimitInfo) {
		super('Rate limit exceeded. Please try again later.');
	}
}

export function createSystemWebhookAdminHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger' | 'redis' | 'publishInternalEvent' | 'systemWebhooks' | 'enqueueSystemWebhookTest'>, config: Pick<RuntimeConfig, 'id'>) {
	const { manager } = resources.dataSource;
	const ids = createIdCodec(config.id);
	const store = createSystemWebhookStore(resources.dataSource);
	const consume = createApiRateLimiter(resources.redis);
	const pending = new Set<Promise<void>>();

	function start(effect: string, work: () => Promise<unknown>) {
		const task = Promise.resolve().then(work).then(() => {}, () => {
			try {
				resources.logger.error('system-webhook.effect-failed', { effect });
			} catch { /* Diagnostics cannot affect committed settings. */ }
		});
		pending.add(task);
		void task.then(() => pending.delete(task));
	}

	const application = createSystemWebhookManagement({
		...store,
		newId: ids.newId,
		clock: Date.now,
		async readActor(userId, atMs) {
			return roleAccessFacts(userId, await readRoleAuthorizationFacts(manager, userId, ids.createdAtFromId), atMs);
		},
		publish(type, row) {
			resources.systemWebhooks.invalidate();
			start(type, () => resources.publishInternalEvent(type, row));
		},
		audit: entry => start(entry.type, () => appendModerationLog(manager, entry, ids.newId)),
	});

	const testDelivery = createSystemWebhookTest({
		find: store.find,
		async readActor(userId, atMs) {
			const facts = await readRoleAuthorizationFacts(manager, userId, ids.createdAtFromId);
			const roles = selectApplicableRoles(facts.roles, facts.assignments, facts.user, atMs);
			const { rateLimitFactor } = evaluatePolicies({ userId, roles, basePolicies: facts.instance.basePolicies, uploadLimitBytes: 0 });
			const exceeded = await consume({ key: 'admin/system-webhook/test', duration: 900000, max: 60 }, userId, rateLimitFactor);
			if (exceeded) {
				throw new SystemWebhookRateExceeded(exceeded);
			}
			return roleAccessFacts(userId, facts, atMs);
		},
		startDelivery(target, event) {
			start('test', () => resources.enqueueSystemWebhookTest(target, event, 1));
		},
	});

	const app = createApiEndpoints({
		authenticate: createTokenAuthenticator(manager, resources.logger),
		logger: resources.logger,
		endpoints: [...(['create', 'delete', 'list', 'show', 'update'] as const).map<ApiEndpoint>(operation => ({
			name: `admin/system-webhook/${operation}`,
			access: { requireCredential: true, requireModerator: true, secure: true, kind: 'write:admin:system-webhook' },
			handle: (access, input) => application[operation](access, input, Date.now()),
			errors: error => error instanceof NoSuchSystemWebhook ? {
				message: 'No such SystemWebhook.', code: 'NO_SUCH_SYSTEM_WEBHOOK',
				id: '38dd1ffe-04b4-6ff5-d8ba-4e6a6ae22c9d', kind: 'server', status: 404,
			} : undefined,
		})), {
			name: 'admin/system-webhook/test',
			access: { requireCredential: true, requireModerator: true, secure: true, kind: 'read:admin:system-webhook' },
			handle: (access, input) => testDelivery(access, input, Date.now()),
			errors(error) {
				if (error instanceof NoSuchSystemWebhookForTest) {
					return { message: 'No such webhook.', code: 'NO_SUCH_WEBHOOK', id: '0c52149c-e913-18f8-5dc7-74870bfe0cf9' };
				}
				if (error instanceof SystemWebhookRateExceeded) {
					return { message: error.message, code: 'RATE_LIMIT_EXCEEDED', id: 'd5826d14-3982-4d2e-8011-b9e9f02499ef', status: 429, info: error.info };
				}
			},
		}],
	});
	return { app, async idle() {
		await Promise.all([...pending]);
	} };
}
