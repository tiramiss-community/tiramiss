/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createChannelFollowStore } from '../platform/database/channel-follow.js';
import { createChannelFollowCache } from '../platform/channel-follow-cache.js';
import type { RuntimeResources } from './create-runtime.js';
import type { InternalEvents } from '../platform/internal-events.js';

export function openChannelFollowing(
	resources: Pick<RuntimeResources, 'dataSource' | 'redis' | 'logger'>,
	events: InternalEvents,
	publish: (type: string, body: object) => Promise<void>,
) {
	const store = createChannelFollowStore(resources.dataSource.manager);
	const cache = createChannelFollowCache({
		redis: resources.redis,
		events,
		read: store.read,
		onError: (error) => resources.logger.error('channel-follow.cache-failed', { error }),
	});
	const pending = new Set<Promise<void>>();
	return {
		cache,
		publish(type: 'followChannel' | 'unfollowChannel', body: { userId: string; channelId: string }) {
			const work = Promise.resolve()
				.then(() => publish(type, body))
				.catch((error) => {
					try {
						resources.logger.error('channel-follow.publish-failed', { error });
					} catch {
						/* Diagnostics cannot reject a committed follow. */
					}
				});
			pending.add(work);
			void work.then(
				() => pending.delete(work),
				() => pending.delete(work),
			);
		},
		async close() {
			while (pending.size) {
				await Promise.allSettled([...pending]);
			}
			await cache.close();
		},
	};
}
