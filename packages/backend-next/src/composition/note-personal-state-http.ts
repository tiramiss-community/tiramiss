/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createNotePersonalState, NotePersonalStateError } from '../modules/note-personal-state/public.js';
import { createNotePersonalStateEndpoints } from '../http/note-personal-state-api.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createNotePersonalStateStore } from '../platform/database/note-personal-state.js';
import { createApiRateLimiter } from '../platform/api-rate-limit.js';
import { createListFavorites } from '../modules/note-personal-state/list-favorites.js';
import { createFavoriteListReader } from '../platform/database/favorites-list.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createNotePersonalStateHttp(resources: RuntimeResources, config: RuntimeConfig) {
	const codec = createIdCodec(config.id);
	const consume = createApiRateLimiter(resources.redis);
	const store = createNotePersonalStateStore(resources.dataSource.manager, codec.createdAtFromId);
	const favorites = createListFavorites({
		...createFavoriteListReader(resources.dataSource.manager, resources.reactionsRedis, { ...config.noteMedia, url: config.url, createdAtFromId: codec.createdAtFromId }, resources.actorEmojis),
		readActor: store.readActor,
		idFromDate: date => codec.newId(date),
		createdAtFromId: codec.createdAtFromId,
	});
	const application = createNotePersonalState({
		...store,
		newId: () => codec.newId(Date.now()),
		startAchievement: userId => resources.favoriteAchievements.start(userId),
		async limit(operation, userId, factor) {
			const exceeded = await consume({ key: `notes/${operation}`, duration: 3600000, max: operation === 'favorites/create' ? 20 : 10 }, userId, factor);
			if (exceeded) {
				throw new NotePersonalStateError('RATE_LIMIT_EXCEEDED', 'd5826d14-3982-4d2e-8011-b9e9f02499ef', 'Rate limit exceeded. Please try again later.', exceeded);
			}
		},
	});
	return createApiEndpoints({ authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger), endpoints: [...createNotePersonalStateEndpoints(application), { name: 'i/favorites', access: { requireCredential: true, kind: 'read:favorites' }, handle: (access, input) => favorites.execute(access, input, Date.now()) }], logger: resources.logger });
}
