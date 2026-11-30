/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createInvites, InviteError } from '../modules/invite/public.js';
import { evaluatePolicies, roleAccessFacts, selectApplicableRoles } from '../modules/role/public.js';
import { createInviteStore } from '../platform/database/invites.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { generateInviteCode } from '../platform/invite-code.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createIdCodec } from '../platform/id-codec.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
import type { InviteOperation } from '../modules/invite/public.js';
export function createInvitesHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger'>, config: RuntimeConfig) {
	const { manager } = resources.dataSource;
	const ids = createIdCodec(config.id);
	const application = createInvites({
		...createInviteStore(resources.dataSource, { url: config.url, createdAtFromId: ids.createdAtFromId }), ...ids, generateCode: generateInviteCode, now: () => Date.now(),
		async readActor(userId, now) {
			const facts = await readRoleAuthorizationFacts(manager, userId, ids.createdAtFromId);
			const access = roleAccessFacts(userId, facts, now);
			return {
				isSuspended: access.isSuspended,
				get isModerator() {
					return access.isModerator;
				},
				get isAdministrator() {
					return access.isAdministrator;
				},
				get policies() {
					return evaluatePolicies({ userId, roles: selectApplicableRoles(facts.roles, facts.assignments, facts.user, now), basePolicies: facts.instance.basePolicies, uploadLimitBytes: Infinity });
				},
			};
		},
	});
	return createApiEndpoints({
		authenticate: createTokenAuthenticator(manager, resources.logger), logger: resources.logger,
		endpoints: (['create', 'delete', 'limit', 'list'] satisfies InviteOperation[]).map(operation => ({
			name: `invite/${operation}`, access: { requireCredential: true, kind: `${operation === 'create' || operation === 'delete' ? 'write' : 'read'}:invite-codes` },
			handle: (access, raw) => application.execute(operation, access, raw, Date.now()),
			errors: error => error instanceof InviteError ? { code: error.code, id: error.id, message: error.message, kind: error.code === 'ROLE_PERMISSION_DENIED' ? 'permission' : 'client' } : undefined,
		})),
	});
}
