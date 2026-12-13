/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { cors } from 'hono/cors';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createInstanceRead, instanceListGetTypes } from '../modules/federation/public.js';
import { roleAccessFacts } from '../modules/role/public.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createInstanceReader } from '../platform/database/instance-read.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeConfig } from '../config/types.js';
import type { RuntimeResources } from './create-runtime.js';

export function createInstanceReadHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger' | 'meta'>, config: Pick<RuntimeConfig, 'id'>) {
	const { manager } = resources.dataSource;
	const ids = createIdCodec(config.id);
	const application = createInstanceRead({
		...createInstanceReader(manager),
		readPolicy: fresh => resources.meta.fetch(fresh),
		async isModerator(actorId) {
			const facts = await readRoleAuthorizationFacts(manager, actorId, ids.createdAtFromId);
			return roleAccessFacts(actorId, facts, Date.now()).isModerator;
		},
	});
	const app = createApiEndpoints({
		endpoints: [
			{ name: 'federation/instances', access: {}, allowGet: true, cacheSec: 3600, getQueryTypes: instanceListGetTypes, handle: application.list },
			{ name: 'federation/show-instance', access: {}, handle: application.show },
			{ name: 'federation/stats', access: {}, allowGet: true, cacheSec: 3600, getQueryTypes: { limit: 'integer' }, handle: application.stats },
		],
		authenticate: createTokenAuthenticator(manager, resources.logger),
		logger: resources.logger,
	});
	const path = '/api/v1/instance/peers';
	const headers = { 'Cache-Control': 'private, max-age=0, must-revalidate' };
	return app.use(path, cors({ origin: '*', allowMethods: ['GET', 'HEAD', 'POST'] }))
		.get(path, async c => {
			try {
				return c.json(await application.peers(), 200, headers);
			} catch (error) {
				resources.logger.error('instance-peers.read-failed', { error });
				return c.text('Internal Server Error', 500, headers);
			}
		});
}
