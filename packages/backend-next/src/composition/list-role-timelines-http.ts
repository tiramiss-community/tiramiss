/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createListRoleTimelinesApi } from '../http/list-role-timelines-api.js';
import { createListRoleTimelines } from '../modules/note/list-role-timelines.js';
import { createFanoutTimelineReader } from '../platform/database/fanout-timeline.js';
import { createListRoleTimelineStore } from '../platform/database/list-role-timeline-store.js';
import { createNoteReader } from '../platform/database/note-reader.js';
import { createIdCodec } from '../platform/id-codec.js';
import { readTimelineLists } from '../platform/timeline-list-reader.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
import type { ApiEndpointsOptions } from '../http/api-endpoint.js';

export function createListRoleTimelinesHttp(resources: RuntimeResources, config: RuntimeConfig, authenticate: ApiEndpointsOptions['authenticate']) {
	const { manager } = resources.dataSource;
	const codec = createIdCodec(config.id);
	return createListRoleTimelinesApi({ authenticate, logger: resources.logger }, createListRoleTimelines({
		...createListRoleTimelineStore(manager, codec.createdAtFromId),
		...createFanoutTimelineReader(manager, codec.createdAtFromId, {
			muted: { fetch: id => resources.userMuting.muted.fetch(id) },
			renoteMuted: { fetch: id => resources.userMuting.renoteMuted.fetch(id) },
			channels: { fetch: id => resources.channelMuting.cache.fetch(id) },
		}),
		settings: () => resources.meta.fetch(),
		lists: names => readTimelineLists(resources.timelinesRedis, names),
		readRoleIds: roleId => resources.timelinesRedis.lrange(`list:roleTimeline:${roleId}`, 0, -1),
		packer: createNoteReader(manager, resources.reactionsRedis,
			{ ...config.noteMedia, url: config.url, createdAtFromId: codec.createdAtFromId }, resources.actorEmojis),
	}, codec.newId));
}
