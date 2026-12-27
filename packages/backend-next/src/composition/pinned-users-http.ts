/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiUser } from 'backend-upstream/entities';
import { IsNull } from 'typeorm';
import { createUserDetailReader } from './user-detail.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createPinnedUsers } from '../modules/pinned-users/public.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { settleAll } from '../application/settle-all.js';
import type { RuntimeConfig } from '../config/types.js';
import type { RuntimeResources } from './create-runtime.js';

export function createPinnedUsersHttp(resources: RuntimeResources, config: RuntimeConfig) {
	const { manager } = resources.dataSource;
	const users = createUserDetailReader(resources, config);
	const repository = manager.getRepository(MiUser);
	const application = createPinnedUsers({
		readAccounts: async () => (await resources.meta.fetch()).pinnedUsers,
		findUserIds: accounts => settleAll(accounts.map(async ({ usernameLower, host }) => {
			const user = await repository.findOne({
				where: { usernameLower, host: host ?? IsNull() },
				select: { id: true },
			});
			return user?.id ?? null;
		})),
		users,
	});
	const app = createApiEndpoints({
		authenticate: createTokenAuthenticator(manager, resources.logger),
		logger: resources.logger,
		endpoints: [{
			name: 'pinned-users',
			access: { requireCredential: false },
			handle: (access, input) => application.list(access, input, Date.now()),
		}],
	});
	return { app, idle: users.idle };
}
