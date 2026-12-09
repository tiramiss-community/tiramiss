/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createGalleryLists } from '../modules/gallery/lists-public.js';
import { GalleryError } from '../modules/gallery/public.js';
import { createGalleryRanking } from '../platform/gallery-ranking.js';
import { createGalleryListStore } from '../platform/database/gallery-lists.js';
import { createGalleryStore } from '../platform/database/gallery.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { GalleryListOperation } from '../modules/gallery/lists-public.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
export function createGalleryListsHttp(resources: Pick<RuntimeResources, 'dataSource' | 'redis' | 'logger'>, config: RuntimeConfig) {
	const ids = createIdCodec(config.id);
	const pending = new Set<Promise<void>>();
	const store = createGalleryListStore(resources.dataSource.manager, ids.newId, { url: config.url, ...config.noteMedia, createdAtFromId: ids.createdAtFromId });
	const application = createGalleryLists({
		...createGalleryStore(resources.dataSource, { url: config.url, ...config.noteMedia, createdAtFromId: ids.createdAtFromId }),
		...store, ...createGalleryRanking(resources.redis, Date.now), now: Date.now, newId: () => ids.newId(Date.now()),
		startCountChange(id, amount) {
			// The pinned endpoints start count updates after saving the like without awaiting them.
			const task = store.changeCount(id, amount).catch(error => {
				try {
					resources.logger.error('gallery.count-failed', { error });
				} catch { /* Preserve saved likes. */ }
			});
			pending.add(task);
			void task.then(() => pending.delete(task));
		},
	});
	const operations = ['like', 'unlike', 'featured', 'popular', 'posts', 'my', 'likes', 'users'] as const;
	const app = createApiEndpoints({
		authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger), logger: resources.logger,
		endpoints: operations.map(operation => {
			const mutation = operation === 'like' || operation === 'unlike';
			const required = mutation || operation === 'my' || operation === 'likes';
			return {
				name: operation === 'users' ? 'users/gallery/posts' : operation === 'my' ? 'i/gallery/posts' : operation === 'likes' ? 'i/gallery/likes' : mutation ? `gallery/posts/${operation}` : `gallery/${operation}`,
				access: { requireCredential: required, ...(required ? { kind: mutation ? 'write:gallery-likes' : operation === 'my' ? 'read:gallery' : 'read:gallery-likes' } : {}) },
				handle: (access, input) => mutation ? application.mutate(operation, access, input, Date.now()) : application.list(operation as GalleryListOperation, access, input, Date.now()),
				errors: error => error instanceof GalleryError ? { code: error.code, id: error.id, message: error.message, ...(error.code === 'YOUR_ACCOUNT_MOVED' ? { kind: 'permission' as const } : {}) } : undefined,
			};
		}),
	});
	return {
		app, async idle() {
			while (pending.size) {
				await Promise.all([...pending]);
			}
		},
	};
}
