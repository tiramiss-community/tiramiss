/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createChannelRelationCache } from './channel-relation-cache.js';

export function createChannelMuteCache(
	options: Omit<Parameters<typeof createChannelRelationCache>[0], 'name' | 'refreshEvent' | 'deleteEvent'>,
) {
	return createChannelRelationCache({
		...options,
		name: 'channelMutingChannels',
		refreshEvent: 'muteChannel',
		deleteEvent: 'unmuteChannel',
	});
}
