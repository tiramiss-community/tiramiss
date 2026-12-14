/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createFeaturedNotesApi } from '../http/featured-notes-api.js';
import { createFeaturedNotes, createUserFeaturedNotes } from '../modules/note/featured-notes.js';
import { createFeaturedNoteReader } from '../platform/database/featured-notes.js';
import { createFeaturedRanking } from '../platform/featured-ranking.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
import type { ApiEndpointsOptions } from '../http/api-endpoint.js';

export function createFeaturedNotesHttp(resources: RuntimeResources, config: RuntimeConfig, authenticate: ApiEndpointsOptions['authenticate']) {
	const codec = createIdCodec(config.id);
	const ports = {
		...createFeaturedNoteReader(resources.dataSource.manager, resources.reactionsRedis,
			{ ...config.noteMedia, url: config.url, createdAtFromId: codec.createdAtFromId },
			resources.actorEmojis, id => resources.userMuting.muted.fetch(id)),
		ranking: createFeaturedRanking(resources.redis, Date.now).read,
		settings: () => resources.meta.fetch(),
	};
	return createFeaturedNotesApi({ authenticate, logger: resources.logger },
		createFeaturedNotes(ports, Date.now, codec.newId),
		createUserFeaturedNotes(ports, Date.now, codec.newId));
}
