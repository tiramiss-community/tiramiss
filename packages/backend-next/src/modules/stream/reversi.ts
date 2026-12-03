/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { object } from './channel.js';
import type { StreamChannelDefinition } from './channel.js';
export function createReversiChannel(): StreamChannelDefinition {
	return {
		requireCredential: true, kind: 'read:account', shouldShare: true,
		create: ({ send }) => ({
			async publish({ channel, message, facts }) {
				if (channel === `reversiStream:${facts.userId}` && object(message) && typeof message.type === 'string') {
					send(message.type, message.body);
				}
			},
		}),
	};
}
