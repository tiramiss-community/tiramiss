/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createAdminStats } from '../modules/admin-stats/public.js';
import { roleAccessFacts } from '../modules/role/public.js';
import { createAdminStatsReader } from '../platform/database/admin-stats.js';
import { readAdminServerInfo } from '../platform/admin-server-info.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createAdminStatsHttp(resources: Pick<RuntimeResources, 'dataSource' | 'redis' | 'logger'>, config: Pick<RuntimeConfig, 'id'>) {
	const { manager } = resources.dataSource;
	const ids = createIdCodec(config.id);
	const stats = createAdminStats({
		...createAdminStatsReader(resources.dataSource),
		authorizationFacts: async userId => roleAccessFacts(userId, await readRoleAuthorizationFacts(manager, userId, ids.createdAtFromId), Date.now()),
		serverInfo: () => readAdminServerInfo(resources.dataSource, resources.redis),
	});
	return createApiEndpoints({
		authenticate: createTokenAuthenticator(manager, resources.logger), logger: resources.logger,
		endpoints: [
			{ name: 'admin/get-index-stats', access: { requireCredential: true, requireAdmin: true, kind: 'read:admin:index-stats' }, handle: stats.indexes },
			{ name: 'admin/get-table-stats', access: { requireCredential: true, requireAdmin: true, kind: 'read:admin:table-stats' }, handle: stats.tables },
			{ name: 'admin/server-info', access: { requireCredential: true, requireModerator: true, kind: 'read:admin:server-info' }, handle: stats.serverInfo },
		],
	});
}
