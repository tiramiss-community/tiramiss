/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createChannelTimeline } from '../modules/note/channel-timeline.js';
import { createChannelTimelineApi } from '../http/channel-timeline-api.js';
import { createChannelTimelineReader } from '../platform/database/channel-timeline.js';
import { createFanoutTimelineReader } from '../platform/database/fanout-timeline.js';
import { createNoteReader } from '../platform/database/note-reader.js';
import { readTimelineLists } from '../platform/timeline-list-reader.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
import type { ApiEndpointsOptions } from '../http/api-endpoint.js';

export function createChannelTimelineHttp(resources: RuntimeResources, config: RuntimeConfig, authenticate: ApiEndpointsOptions['authenticate']) {
	const manager = resources.dataSource.manager;
	const codec = createIdCodec(config.id);
	return createChannelTimelineApi({ authenticate, logger: resources.logger }, createChannelTimeline({
		...createChannelTimelineReader(manager, codec.createdAtFromId),
		...createFanoutTimelineReader(manager, codec.createdAtFromId, {
			muted: { fetch: id => resources.userMuting.muted.fetch(id) },
			renoteMuted: { fetch: id => resources.userMuting.renoteMuted.fetch(id) },
			channels: { fetch: id => resources.channelMuting.cache.fetch(id) },
		}),
		packer: createNoteReader(manager, resources.reactionsRedis, { ...config.noteMedia, url: config.url, createdAtFromId: codec.createdAtFromId }, resources.actorEmojis),
		settings: () => resources.meta.fetch(),
		lists: names => readTimelineLists(resources.timelinesRedis, names),
	}, codec.newId));
}
