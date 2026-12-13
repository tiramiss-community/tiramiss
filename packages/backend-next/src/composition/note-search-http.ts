/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createNoteSearchApi } from '../http/note-search-api.js';
import { createNoteSearch } from '../modules/search/notes.js';
import { evaluatePolicies, selectApplicableRoles } from '../modules/role/public.js';
import { createNoteSearchReader } from '../platform/database/note-search.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { ApiEndpointsOptions } from '../http/api-endpoint.js';
import type { RuntimeConfig } from '../config/types.js';

export function createNoteSearchHttp(resources: RuntimeResources, config: RuntimeConfig, authenticate: ApiEndpointsOptions['authenticate']) {
	const { manager } = resources.dataSource;
	const codec = createIdCodec(config.id);
	const search = createNoteSearch({
		readPage: createNoteSearchReader(manager, resources.reactionsRedis, { ...config.noteMedia, url: config.url, createdAtFromId: codec.createdAtFromId }, resources.actorEmojis, () => resources.meta.fetch()),
		async canSearchNotes(viewerId, now) {
			if (viewerId === null) {
				const { policies } = await resources.meta.fetch();
				return evaluatePolicies({ userId: null, roles: [], basePolicies: policies, uploadLimitBytes: 0 }).canSearchNotes;
			}
			const { roles, assignments, user, instance } = await readRoleAuthorizationFacts(manager, viewerId, codec.createdAtFromId);
			const applicable = selectApplicableRoles(roles, assignments, user, now);
			return evaluatePolicies({ userId: viewerId, roles: applicable, basePolicies: instance.basePolicies, uploadLimitBytes: 0 }).canSearchNotes;
		},
	}, config.fulltextSearch?.provider ?? 'sqlLike', codec.newId);
	return createNoteSearchApi({ authenticate, logger: resources.logger }, search, config.fulltextSearch?.provider !== 'meilisearch');
}
