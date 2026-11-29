/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createNoteStateRead } from '../modules/note-state-read/public.js';
import { createNoteStateReadEndpoints } from '../http/note-state-read-api.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createNoteStateReadStore } from '../platform/database/note-state-read.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createNoteStateReadHttp(resources: RuntimeResources, config: RuntimeConfig) {
	return createApiEndpoints({
		authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger),
		endpoints: createNoteStateReadEndpoints(createNoteStateRead(createNoteStateReadStore(resources.dataSource.manager, resources.reactionsRedis, new URL(config.url).host))),
		logger: resources.logger,
	});
}
