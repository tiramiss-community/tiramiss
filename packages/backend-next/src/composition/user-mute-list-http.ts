/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createUserDetailReader } from './user-detail.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createUserMuteList } from '../modules/user-mute/list.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createUserMuteListStore } from '../platform/database/user-mute-list.js';
import { createUserRelationStore } from '../platform/database/user-relation.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeConfig } from '../config/types.js';
import type { RuntimeResources } from './create-runtime.js';

export function createUserMuteListHttp(resources: RuntimeResources, config: RuntimeConfig) {
	const manager = resources.dataSource.manager;
	const ids = createIdCodec(config.id);
	const users = createUserDetailReader(resources, config);
	const application = createUserMuteList({
		...createUserMuteListStore(manager),
		readActor: createUserRelationStore(manager).readActor,
		users,
		createdAtFromId: ids.createdAtFromId,
		idFromDate: ids.newId,
	});
	const app = createApiEndpoints({
		authenticate: createTokenAuthenticator(manager, resources.logger),
		logger: resources.logger,
		endpoints: (['mute', 'renote-mute'] as const).map(kind => ({
			name: `${kind}/list`,
			access: { requireCredential: true, kind: 'read:mutes' },
			handle: (access, raw) => application.list(kind, access, raw, Date.now),
		})),
	});
	return { app, idle: users.idle };
}
