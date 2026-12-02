/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createPushRegistration, PushRegistrationError } from '../modules/push-registration/public.js';
import { createPushRegistrationStore } from '../platform/database/push-registration.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createIdCodec } from '../platform/id-codec.js';
import { createApiRateLimiter } from '../platform/api-rate-limit.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { evaluatePolicies, selectApplicableRoles } from '../modules/role/public.js';
import { ipRateActor } from './flash-http.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
export function createPushRegistrationHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger' | 'redis' | 'meta' | 'pushSubscriptions'>, config: RuntimeConfig) {
	const store = createPushRegistrationStore(resources.dataSource.manager);
	const ids = createIdCodec(config.id);
	const consume = createApiRateLimiter(resources.redis);

	async function limit(userId: string, factor: number) {
		const exceeded = await consume({ key: 'sw/unregister', duration: 3600000, max: 30 }, userId, factor);
		if (exceeded) {
			throw new PushRegistrationError('RATE_LIMIT_EXCEEDED', 'd5826d14-3982-4d2e-8011-b9e9f02499ef', 'Rate limit exceeded. Please try again later.', exceeded);
		}
	}

	const application = createPushRegistration({
		...store, newId: () => ids.newId(Date.now()), publicKey: async () => (await resources.meta.fetch()).swPublicKey,
		refresh(userId) {
			void resources.pushSubscriptions.refresh(userId).catch(error => resources.logger.error('push-subscription.refresh-failed', { error }));
		},
		async limit(userId) {
			const facts = await readRoleAuthorizationFacts(resources.dataSource.manager, userId, ids.createdAtFromId);
			const roles = selectApplicableRoles(facts.roles, facts.assignments, facts.user, Date.now());
			await limit(userId, evaluatePolicies({ userId, roles, basePolicies: facts.instance.basePolicies, uploadLimitBytes: 0 }).rateLimitFactor);
		},
	});
	return createApiEndpoints({
		authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger), logger: resources.logger, endpoints: (['register', 'show-registration', 'update-registration', 'unregister'] as const).map(operation => ({
			name: `sw/${operation}`, access: { requireCredential: operation !== 'unregister', secure: operation !== 'unregister' },
			limitGuest: operation === 'unregister' ? async ip => {
				if (ip !== undefined && config.enableIpRateLimit !== false) {
					await limit(ipRateActor(ip), 1);
				}
			} : undefined,
			handle: (access, input) => application[operation](access, input),
			errors: error => error instanceof PushRegistrationError ? { code: error.code, id: error.id, message: error.message, ...(error.info ? { info: error.info } : {}), ...(error.code === 'RATE_LIMIT_EXCEEDED' ? { status: 429 } : {}) } : undefined,
		}))
	});
}
