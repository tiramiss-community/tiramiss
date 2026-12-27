/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { isPureRenoteView } from '../note-terms/public.js';
import { object } from './channel.js';
import { hideStreamNote, noteMuted, noteVisible } from './policy.js';
import type { StreamChannelDefinition, StreamPorts } from './channel.js';
import type { StreamNote } from './policy.js';

export function createChannelChannel(ports: StreamPorts): StreamChannelDefinition {
	return {
		requireCredential: false, kind: null, shouldShare: false,
		create({ params, send }) {
			const channelId = params.channelId;
			if (typeof channelId !== 'string') {
				// Upstream acknowledges void init while leaving the subscription inert.
				return {};
			}
			return {
				async publish({ channel, message, facts, hidingFollowing }) {
					if (channel !== 'notesStream' || !object(message)) {
						return;
					}
					const note = message as StreamNote;
					if (note.channelId !== channelId || !noteVisible(note, facts) || noteMuted(note, facts, channelId)) {
						return;
					}
					if (facts.userId === null && [note, note.renote, note.reply].some(related => related?.user.requireSigninToViewContents)) {
						return;
					}
					let hidingFacts = facts;
					if (hidingFollowing) {
						const chain: StreamNote[] = [];
						for (let current: StreamNote | null | undefined = note; current; current = current.renote) {
							chain.push(current);
							if (current.reply) {
								chain.push(current.reply);
							}
						}
						if (chain.some(related => related.visibility === 'followers' && related.userId !== facts.userId)) {
							const following = await hidingFollowing();
							hidingFacts = { ...facts, following: new Map([...following].map(userId => [userId, { withReplies: false }])) };
						}
					}
					const filtered = hideStreamNote(note, hidingFacts, ports.now());
					if (!filtered) {
						return;
					}
					if (facts.userId !== null && isPureRenoteView(filtered) && filtered.renote && Object.keys(filtered.renote.reactions ?? {}).length > 0) {
						filtered.renote.myReaction = await ports.reaction(filtered.renote);
					}
					send('note', filtered);
				},
			};
		},
	};
}

export function createClipChannel(ports: StreamPorts): StreamChannelDefinition {
	return {
		requireCredential: false, kind: null, shouldShare: false,
		async create({ params, send }) {
			const clipId = params.clipId;
			if (typeof clipId !== 'string') {
				return null;
			}
			const clip = await ports.clip?.(clipId);
			if (!clip || (!clip.isPublic && clip.userId !== ports.facts().userId)) {
				return null;
			}
			return {
				async publish({ channel, message }) {
					if (channel === `clipStream:${clipId}` && object(message) && (message.type === 'updated' || message.type === 'deleted')) {
						send(message.type, null);
					}
				},
			};
		},
	};
}
