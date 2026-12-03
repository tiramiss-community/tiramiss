/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput } from '../modules/access/public.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { readRetention } from '../platform/database/retention.js';
import type { RuntimeResources } from './create-runtime.js';
const parse = compileInput({ type: 'object', properties: {}, required: [] });
export function createRetentionHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger'>) {
	return createApiEndpoints({
		authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger), logger: resources.logger,
		endpoints: [{ name: 'retention', access: {}, allowGet: true, cacheSec: 3600, handle: async (_access, input) => {
			parse(input);
			return readRetention(resources.dataSource.manager);
		} }],
	});
}
