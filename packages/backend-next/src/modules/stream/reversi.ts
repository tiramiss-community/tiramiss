/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { object } from './channel.js';
import type { StreamChannelDefinition, StreamPorts } from './channel.js';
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

export function createReversiGameChannel(ports: StreamPorts): StreamChannelDefinition {
	return {
		requireCredential: false, kind: null, shouldShare: false,
		create: ({ params, send }) => {
			const gameId = typeof params.gameId === 'string' ? params.gameId : null;
			return {
				async publish({ channel, message }) {
					if (gameId !== null && channel === `reversiGameStream:${gameId}` && object(message) && typeof message.type === 'string') {
						send(message.type, message.body);
					}
				},
				onMessage(type, body) {
					const userId = ports.facts().userId;
					if (userId !== null && gameId !== null) {
						ports.reversiGame?.command(gameId, userId, type, body);
					}
				},
			};
		},
	};
}
