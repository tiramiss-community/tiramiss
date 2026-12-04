/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput } from '../modules/access/public.js';
import { readPublicStats } from '../modules/stats/public.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createPublicStatsCounts } from '../platform/database/public-stats.js';
import type { RuntimeResources } from './create-runtime.js';

const parse = compileInput({ type: 'object', properties: {}, required: [] });
export function createPublicStatsHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger' | 'noteCharts'>) {
	const counts = createPublicStatsCounts(resources.dataSource.manager);
	return createApiEndpoints({
		authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger), logger: resources.logger,
		endpoints: [{ name: 'stats', access: {}, handle: async (_access, input) => {
			parse(input);
			return readPublicStats({ ...counts, readChart: (series, span, amount, offset) => resources.noteCharts.read(series, span, amount, offset, null) });
		} }],
	});
}
