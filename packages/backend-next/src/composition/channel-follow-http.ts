/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createChannelFollowing } from '../modules/channel/follow.js';
import { ChannelError } from '../modules/channel/public.js';
import { createChannelFollowStore, readFollowedChannelPins } from '../platform/database/channel-follow.js';
import { createChannelManagementStore } from '../platform/database/channel-management.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createIdCodec } from '../platform/id-codec.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createChannelFollowHttp(resources: RuntimeResources, config: RuntimeConfig) {
	const ids = createIdCodec(config.id);
	const channels = createChannelManagementStore(resources.dataSource, {
		url: config.url,
		...config.noteMedia,
		createdAtFromId: ids.createdAtFromId,
	});
	const application = createChannelFollowing({
		...channels,
		...createChannelFollowStore(resources.dataSource.manager),
		newId: () => ids.newId(Date.now()),
		idFromDate: ids.newId,
		publish: (type, body) => resources.channelFollowing.publish(type, body),
		async load(row, viewerId, detailed, now) {
			const materials = await channels.load(row, viewerId, detailed, now);
			// Source pack resolves pins even for the compact followed response.
			await readFollowedChannelPins(resources.dataSource.manager, row.pinnedNoteIds);
			return materials;
		},
	});
	return createApiEndpoints({
		authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger),
		logger: resources.logger,
		endpoints: (['follow', 'unfollow', 'followed'] as const).map((operation) => ({
			name: `channels/${operation}`,
			access: { requireCredential: true, kind: operation === 'followed' ? 'read:channels' : 'write:channels' },
			handle: (access, raw) => application.execute(operation, access, raw, Date.now()),
			errors: (error) =>
				error instanceof ChannelError
					? {
							code: error.code,
							id: error.id,
							message: error.message,
							...(error.code === 'YOUR_ACCOUNT_MOVED' ? { kind: 'permission' as const } : {}),
						}
					: undefined,
		})),
	});
}
