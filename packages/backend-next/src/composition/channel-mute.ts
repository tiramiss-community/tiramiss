/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createChannelMuting, ChannelMuteError } from '../modules/channel-mute/public.js';
import { createChannelMuteStore } from '../platform/database/channel-mute.js';
import { createChannelMuteCache } from '../platform/channel-mute-cache.js';
import { createIdCodec } from '../platform/id-codec.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import type { RuntimeConfig } from '../config/types.js';
import type { RuntimeResources } from './create-runtime.js';
export function createChannelMuteHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger' | 'channelMuting'>) {
	return createApiEndpoints({
		authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger), logger: resources.logger,
		endpoints: (['create', 'delete'] as const).map(operation => ({
			name: `channels/mute/${operation}`, access: { requireCredential: true, kind: 'write:channels' },
			handle: (access, raw) => resources.channelMuting.application.execute(operation, access, raw, Date.now),
			errors: error => error instanceof ChannelMuteError ? { code: error.code, id: error.id, message: error.message, ...(error.code === 'YOUR_ACCOUNT_MOVED' ? { kind: 'permission' as const } : {}) } : undefined,
		})),
	});
}
export function createChannelMuteRuntime(options: {
	store: ReturnType<typeof createChannelMuteStore>;
	cache: ReturnType<typeof createChannelMuteCache>;
	publish(type: string, body: object): Promise<void>;
	onError(error: unknown): void;
	id: RuntimeConfig['id'];
}) {
	const pending = new Set<Promise<void>>();
	let closed = false;

	function start(work: () => Promise<unknown>) {
		const task = Promise.resolve().then(work).then(() => { }, error => {
			try {
				options.onError(error);
			} catch { /* A committed mutation stays successful when diagnostics fail. */ }
		});
		pending.add(task);
		void task.then(() => pending.delete(task), () => pending.delete(task));
	}

	const ids = createIdCodec(options.id);
	const application = createChannelMuting({ ...options.store,
		isMuted: async (id, channelId) => (await options.cache.get(id))?.has(channelId) ?? false,
		newId: () => ids.newId(Date.now()),
		publish: (type, body) => start(() => options.publish(type, body)),
	});
	return {
		application, cache: options.cache,
		eraseExpired(now: number): Promise<void> {
			if (closed) {
				return Promise.reject(new Error('Channel muting is closed'));
			}
			const work = (async () => {
				for (const id of await options.store.eraseExpired(now)) {
					start(() => options.cache.refresh(id));
				}
			})();
			pending.add(work);
			void work.then(() => pending.delete(work), () => pending.delete(work));
			return work;
		},
		async idle() {
			while (pending.size) {
				await Promise.allSettled([...pending]);
			}
		},
		async close() {
			closed = true;
			while (pending.size) {
				await Promise.allSettled([...pending]);
			}
			await options.cache.close();
		},
	};
}
