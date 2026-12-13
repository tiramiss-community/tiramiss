/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createUserDetailReader } from './user-detail.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { roleResponse } from '../http/role-response.js';
import { createAdminUsers, EmailUserNotFound } from '../modules/admin-users/public.js';
import { createAdminUserStore } from '../platform/database/admin-users.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { createRoleShowReader } from '../platform/database/role-show.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeConfig } from '../config/types.js';
import type { RuntimeResources } from './create-runtime.js';

export function createAdminUsersHttp(resources: RuntimeResources, config: RuntimeConfig) {
	const { manager } = resources.dataSource;
	const { createdAtFromId } = createIdCodec(config.id);
	const users = createUserDetailReader(resources, config);
	const reader = createAdminUsers({
		...createAdminUserStore(manager),
		users,
		readRoleFacts: id => readRoleAuthorizationFacts(manager, id, createdAtFromId),
		readRoleDisplay: createRoleShowReader(manager, createdAtFromId).packDefinitions,
		createdAtFromId,
		uploadLimitBytes: config.maxFileSize ?? 250 * 1024 * 1024,
	});
	const moderator = { requireCredential: true, requireModerator: true, kind: 'read:admin:show-user' };
	const app = createApiEndpoints({
		authenticate: createTokenAuthenticator(manager, resources.logger),
		logger: resources.logger,
		endpoints: [{
			name: 'admin/accounts/find-by-email',
			access: { requireCredential: true, requireAdmin: true, kind: 'read:admin:account' },
			handle: (access, input) => reader.findByEmail(access, input, Date.now()),
			errors: error => error instanceof EmailUserNotFound ? {
				message: 'No such user who has the email address.',
				code: 'USER_NOT_FOUND',
				id: 'cb865949-8af5-4062-a88c-ef55e8786d1d',
			} : undefined,
		}, {
			name: 'admin/get-user-ips',
			access: { requireCredential: true, requireAdmin: true, kind: 'read:admin:user-ips' },
			handle: (access, input) => reader.getIps(access, input, Date.now()),
		}, {
			name: 'admin/show-user',
			access: moderator,
			async handle(access, input) {
				const detail = await reader.showUser(access, input, Date.now());
				return { ...detail, roles: detail.roles.map(roleResponse) };
			},
		}, {
			name: 'admin/show-users',
			access: moderator,
			handle: (access, input) => reader.showUsers(access, input, Date.now()),
		}],
	});
	return { app, idle: users.idle };
}
