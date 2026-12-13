/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createUserDetailReader } from './user-detail.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createModerationLogReader } from '../modules/audit/read.js';
import { roleAccessFacts } from '../modules/role/public.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createModerationLogStore } from '../platform/database/moderation-log.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeConfig } from '../config/types.js';
import type { RuntimeResources } from './create-runtime.js';

export function createModerationLogsHttp(resources: RuntimeResources, config: RuntimeConfig) {
	const { manager } = resources.dataSource;
	const ids = createIdCodec(config.id);
	const users = createUserDetailReader(resources, config);
	const reader = createModerationLogReader({
		...createModerationLogStore(manager),
		users,
		createdAtFromId: ids.createdAtFromId,
		idFromDate: ids.newId,
		authorizationFacts: async (id, now) => roleAccessFacts(id, await readRoleAuthorizationFacts(manager, id, ids.createdAtFromId), now),
	});
	const app = createApiEndpoints({
		authenticate: createTokenAuthenticator(manager, resources.logger),
		logger: resources.logger,
		endpoints: [{
			name: 'admin/show-moderation-logs',
			access: { requireCredential: true, requireAdmin: true, kind: 'read:admin:show-moderation-log' },
			handle: (access, input) => reader.list(access, input, Date.now()),
		}],
	});
	return { app, idle: users.idle };
}
