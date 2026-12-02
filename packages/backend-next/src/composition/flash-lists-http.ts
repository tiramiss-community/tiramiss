/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createFlashLists } from '../modules/flash/lists-public.js';
import { FlashError } from '../modules/flash/public.js';
import { createFlashListStore } from '../platform/database/flash-lists.js';
import { createFlashStore } from '../platform/database/flash.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { FlashListOperation } from '../modules/flash/lists-public.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
export function createFlashListsHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger'>, config: RuntimeConfig) {
	const ids = createIdCodec(config.id);
	const pending = new Set<Promise<void>>();
	const store = createFlashListStore(resources.dataSource.manager, ids.newId, { url: config.url, ...config.noteMedia, createdAtFromId: ids.createdAtFromId });
	const application = createFlashLists({
		...createFlashStore(resources.dataSource, { url: config.url, ...config.noteMedia, createdAtFromId: ids.createdAtFromId }),
		...store, newId: () => ids.newId(Date.now()),
		startCountChange(id, amount) {
			// The pinned endpoints start count updates after saving the like without awaiting them.
			const task = store.changeCount(id, amount).catch(error => {
				try {
					resources.logger.error('flash.count-failed', { error });
				} catch { /* Preserve saved likes. */ }
			});
			pending.add(task);
			void task.then(() => pending.delete(task));
		},
	});
	const operations = ['like', 'unlike', 'featured', 'my', 'my-likes', 'search', 'users'] as const;
	const app = createApiEndpoints({
		authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger), logger: resources.logger,
		endpoints: operations.map(operation => {
			const mutation = operation === 'like' || operation === 'unlike';
			const required = mutation || operation === 'my' || operation === 'my-likes';
			return {
				name: operation === 'users' ? 'users/flashs' : `flash/${operation}`,
				access: { requireCredential: required, ...(required ? { kind: mutation ? 'write:flash-likes' : operation === 'my' ? 'read:flash' : 'read:flash-likes' } : {}) },
				handle: (access, input) => mutation ? application.mutate(operation, access, input, Date.now()) : application.list(operation as FlashListOperation, access, input, Date.now()),
				errors: error => error instanceof FlashError ? { code: error.code, id: error.id, message: error.message, ...(error.code === 'YOUR_ACCOUNT_MOVED' ? { kind: 'permission' as const } : {}) } : undefined,
			};
		}),
	});
	return {
		app, async idle() {
			while (pending.size) {
				await Promise.all([...pending]);
			}
		}
	};
}
