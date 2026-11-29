/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createPublicStatusApi } from '../http/public-status-api.js';
import { createPublicStatus } from '../modules/public-status/public.js';
import { countOnlineUsers } from '../platform/database/public-status.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { readSystemInformation } from '../platform/system-information.js';
import type { RuntimeResources } from './create-runtime.js';

export function createPublicStatusHttp(resources: Pick<RuntimeResources, 'meta' | 'dataSource' | 'logger'>) {
	return createPublicStatusApi(createPublicStatus({
		now: Date.now,
		countOnline: after => countOnlineUsers(resources.dataSource.manager, after),
		machineStatsEnabled: async () => (await resources.meta.fetch()).enableServerMachineStats,
		readSystemInfo: readSystemInformation,
	}), {
		authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger),
		logger: resources.logger,
	});
}
