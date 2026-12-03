/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createExternalResources } from '../modules/external-resources/public.js';
import { evaluatePolicies, roleAccessFacts, selectApplicableRoles } from '../modules/role/public.js';
import { createExternalResourceEndpoints } from '../http/external-resources-api.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createApiRateLimiter } from '../platform/api-rate-limit.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { createIdCodec } from '../platform/id-codec.js';
import { ipRateActor } from './flash-http.js';
import type { ExternalResourceOperation } from '../modules/external-resources/public.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
import type { ApiErrorBody } from '../http/api-error.js';

class RateLimitError extends Error {
	constructor(readonly body: ApiErrorBody) {
		super(body.message);
	}
}
export function createExternalResourcesHttp(resources: Pick<RuntimeResources, 'dataSource' | 'redis' | 'logger' | 'outboundHttp'>, config: Pick<RuntimeConfig, 'id' | 'enableIpRateLimit'>) {
	const { manager } = resources.dataSource;
	const ids = createIdCodec(config.id);
	const consume = createApiRateLimiter(resources.redis);
	const facts = (userId: string) => readRoleAuthorizationFacts(manager, userId, ids.createdAtFromId);

	async function limit(operation: ExternalResourceOperation, actorId: string, factor: number) {
		const exceeded = await consume({ key: operation, duration: operation === 'fetch-rss' ? 60000 : 3600000, max: operation === 'fetch-rss' ? 300 : 50 }, actorId, factor);
		if (exceeded) {
			throw new RateLimitError({ message: 'Rate limit exceeded. Please try again later.', code: 'RATE_LIMIT_EXCEEDED', id: 'd5826d14-3982-4d2e-8011-b9e9f02499ef', status: 429, info: exceeded });
		}
	}

	const application = createExternalResources({
		send: (...args) => resources.outboundHttp.send(...args),
		getJson: (...args) => resources.outboundHttp.getJson(...args),
		async readActor(userId) {
			const material = await facts(userId);
			const now = Date.now();
			const roles = selectApplicableRoles(material.roles, material.assignments, material.user, now);
			return {
				access: roleAccessFacts(userId, material, now),
				rateLimitFactor: evaluatePolicies({ userId, roles, basePolicies: material.instance.basePolicies, uploadLimitBytes: 0 }).rateLimitFactor,
			};
		},
		limit,
	});
	const endpoints = createExternalResourceEndpoints(application, async ip => {
		if (ip !== undefined && config.enableIpRateLimit !== false) {
			await limit('fetch-rss', ipRateActor(ip), 1);
		}
	}).map(endpoint => ({ ...endpoint, errors: (error: unknown) => error instanceof RateLimitError ? error.body : endpoint.errors?.(error) }));
	return createApiEndpoints({ endpoints, authenticate: createTokenAuthenticator(manager, resources.logger), logger: resources.logger });
}
