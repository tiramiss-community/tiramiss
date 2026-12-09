/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import type { RuntimeResources } from './create-runtime.js';
export function createExpiredMutingsHandler(resources: Pick<RuntimeResources, 'userMuting' | 'channelMuting'>, now: () => number = Date.now) {
	return async () => {
		await resources.userMuting.eraseExpired(now());
		await resources.channelMuting.eraseExpired(now());
	};
}
