/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiUser } from 'backend-upstream/entities';
import { createUserListBrowse } from '../modules/user-list/browse.js';
import { createUserListBrowseStore } from '../platform/database/user-list-browse.js';
import { createUserLists, UserListError } from '../modules/user-list/public.js';
import { evaluatePolicies, selectApplicableRoles } from '../modules/role/public.js';
import { createUserListStore } from '../platform/database/user-lists.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createIdCodec } from '../platform/id-codec.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import type { ApiEndpoint } from '../http/api-endpoint.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createUserListsHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger'>, config: RuntimeConfig) {
	const { manager } = resources.dataSource;
	const ids = createIdCodec(config.id);
	const application = createUserLists({
		...createUserListStore(manager), ...ids,
		async readActor(id) {
			const user = await manager.getRepository(MiUser).findOneByOrFail({ id });
			return { isSuspended: user.isSuspended, isModerator: false, isAdministrator: false, movedToUri: user.movedToUri };
		},
		async readLimit(userId, now) {
			const facts = await readRoleAuthorizationFacts(manager, userId, ids.createdAtFromId);
			return evaluatePolicies({ userId, roles: selectApplicableRoles(facts.roles, facts.assignments, facts.user, now), basePolicies: facts.instance.basePolicies, uploadLimitBytes: Infinity }).userListLimit;
		},
	});
	const browse = createUserListBrowse({
		...createUserListBrowseStore(manager), ...ids,
		async readActor(id) {
			const user = await manager.getRepository(MiUser).findOneByOrFail({ id });
			return { isSuspended: user.isSuspended, isModerator: false, isAdministrator: false };
		},
	});
	return createApiEndpoints({
		authenticate: createTokenAuthenticator(manager, resources.logger), logger: resources.logger,
		endpoints: [...(['create', 'update', 'delete'] as const).map<ApiEndpoint>(operation => ({
			name: `users/lists/${operation}`, access: { requireCredential: true, kind: 'write:account' },
			handle: (access, input) => application.execute(operation, access, input, Date.now()),
			errors: error => error instanceof UserListError ? { code: error.code, id: error.id, message: error.message, kind: error.code === 'YOUR_ACCOUNT_MOVED' ? 'permission' : 'client' } : undefined,
		})), ...(['show', 'list', 'favorite', 'unfavorite'] as const).map<ApiEndpoint>(operation => ({
			name: `users/lists/${operation}`,
			access: { requireCredential: operation === 'favorite' || operation === 'unfavorite', kind: operation === 'show' || operation === 'list' ? 'read:account' : 'write:account' },
			handle: (access, input) => browse.execute(operation, access, input),
			errors: error => error instanceof UserListError ? { code: error.code, id: error.id, message: error.message, kind: 'client' as const } : undefined,
		}))],
	});
}
