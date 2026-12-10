/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createMutedChannelList } from '../modules/channel-mute/list.js';
import { ChannelMuteError } from '../modules/channel-mute/public.js';
import { createChannelMuteStore } from '../platform/database/channel-mute.js';
import { createChannelMuteListStore } from '../platform/database/channel-mute-list.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createChannelMuteListHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger'>, config: RuntimeConfig) {
	const ids = createIdCodec(config.id);
	const application = createMutedChannelList({
		...createChannelMuteListStore(resources.dataSource.manager, { url: config.url, ...config.noteMedia, createdAtFromId: ids.createdAtFromId }),
		readActor: createChannelMuteStore(resources.dataSource.manager).readActor,
		createdAtFromId: ids.createdAtFromId,
	});
	return createApiEndpoints({
		authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger), logger: resources.logger,
		endpoints: [{
			name: 'channels/mute/list', access: { requireCredential: true, kind: 'read:channels' },
			handle: (access, input) => application(access, input, Date.now),
			errors: error => error instanceof ChannelMuteError ? { code: error.code, id: error.id, message: error.message, kind: 'permission' } : undefined,
		}],
	});
}
