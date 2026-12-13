/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiUser } from 'backend-upstream/entities';
import { In } from 'typeorm';
import { createUserDetailReader } from './user-detail.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { AnonymousUserSearch, createUserSearch, UserSearchRoleDenied } from '../modules/search/users.js';
import { evaluatePolicies, selectApplicableRoles } from '../modules/role/public.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { readMeta } from '../platform/database/meta.js';
import { readNoteAuthors } from '../platform/database/note-authors.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { createUserSearchStore } from '../platform/database/user-search.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeConfig } from '../config/types.js';
import type { RuntimeResources } from './create-runtime.js';

export function createUserSearchHttp(resources: RuntimeResources, config: RuntimeConfig) {
	const { manager } = resources.dataSource;
	const { createdAtFromId } = createIdCodec(config.id);
	const url = new URL(config.url);
	const detailed = createUserDetailReader(resources, config);
	const application = createUserSearch({
		...createUserSearchStore(manager, url.hostname),
		detailed,
		async readLite(ids, viewerId, now) {
			if (!ids.length) {
				return [];
			}
			const users = await manager.getRepository(MiUser).findBy({ id: In([...new Set(ids)]) });
			const [meta, emojis] = await Promise.all([
				readMeta(manager),
				resources.actorEmojis.remote(users, url.host),
			]);
			const authors = await readNoteAuthors(manager, ids, viewerId, meta, { url: config.url, createdAtFromId }, now, emojis, true, users);
			return Array.from(authors.values(), author => author.view);
		},
		async canSearchUsers(userId, now) {
			const { user, instance, roles, assignments } = await readRoleAuthorizationFacts(manager, userId, createdAtFromId);
			if (instance.rootUserId === userId) {
				return true;
			}
			const applicable = selectApplicableRoles(roles, assignments, user, now);
			const policies = evaluatePolicies({ userId, roles: applicable, basePolicies: instance.basePolicies, uploadLimitBytes: Infinity });
			return policies.canSearchUsers || applicable.some(role => role.isAdministrator);
		},
	});

	const app = createApiEndpoints({
		authenticate: createTokenAuthenticator(manager, resources.logger),
		logger: resources.logger,
		endpoints: [
			{
				name: 'users/search',
				access: { requireCredential: false },
				handle: (access, input) => application.search(input, access.credential?.userId ?? null, Date.now()),
				errors(error) {
					if (error instanceof AnonymousUserSearch) {
						// The source throws before entering endpoint execution and serializes only the error message.
						return Response.json({ error: { message: error.message } }, { status: 500 });
					}
					return error instanceof UserSearchRoleDenied ? {
						message: error.message, code: 'ROLE_PERMISSION_DENIED', kind: 'permission', id: '7f86f06f-7e15-4057-8561-f4b6d4ac755a',
					} : undefined;
				},
			},
			{
				name: 'users/search-by-username-and-host',
				access: { requireCredential: false },
				handle: (access, input) => application.searchByUsernameAndHost(input, access.credential?.userId ?? null, Date.now()),
			},
			{
				name: 'hashtags/users',
				access: { requireCredential: false },
				handle: (access, input) => application.listHashtagUsers(input, access.credential?.userId ?? null, Date.now()),
			},
		],
	});

	return { app, idle: detailed.idle };
}
