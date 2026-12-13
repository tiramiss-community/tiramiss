/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createPublicTimelinesApi } from '../http/public-timelines-api.js';
import { createPublicTimelines } from '../modules/note/public.js';
import { createFanoutTimelineReader } from '../platform/database/fanout-timeline.js';
import { createPublicTimelineReader } from '../platform/database/public-timelines.js';
import { createNoteReader } from '../platform/database/note-reader.js';
import { readStreamingTimelinePolicies } from '../platform/database/streaming-timeline-policies.js';
import { createIdCodec } from '../platform/id-codec.js';
import { readTimelineLists } from '../platform/timeline-list-reader.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
import type { ApiEndpointsOptions } from '../http/api-endpoint.js';

export function createPublicTimelinesHttp(resources: RuntimeResources, config: RuntimeConfig, authenticate: ApiEndpointsOptions['authenticate']) {
	const manager = resources.dataSource.manager;
	const codec = createIdCodec(config.id);
	return createPublicTimelinesApi({ authenticate, logger: resources.logger }, createPublicTimelines({
		...createPublicTimelineReader(manager, codec.createdAtFromId, Date.now),
		...createFanoutTimelineReader(manager, codec.createdAtFromId, {
			muted: { fetch: id => resources.userMuting.muted.fetch(id) },
			renoteMuted: { fetch: id => resources.userMuting.renoteMuted.fetch(id) },
			channels: { fetch: id => resources.channelMuting.cache.fetch(id) },
		}),
		packer: createNoteReader(manager, resources.reactionsRedis, { ...config.noteMedia, url: config.url, createdAtFromId: codec.createdAtFromId }, resources.actorEmojis),
		policies: (viewer, now) => readStreamingTimelinePolicies(manager, viewer, codec.createdAtFromId, now),
		settings: () => resources.meta.fetch(),
		lists: names => readTimelineLists(resources.timelinesRedis, names),
	}, codec.newId));
}
