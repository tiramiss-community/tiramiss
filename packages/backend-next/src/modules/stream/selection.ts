/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { isPureRenoteView } from '../note-terms/public.js';
import { object } from './channel.js';
import { hideStreamNote, noteMuted, noteVisible } from './policy.js';
import type { StreamChannelDefinition, StreamPorts, StreamPublication } from './channel.js';
import type { StreamNote } from './policy.js';

type Selection = 'userList' | 'roleTimeline' | 'antenna';

async function selectedNote(note: StreamNote, publication: StreamPublication, ports: StreamPorts): Promise<StreamNote | null> {
	let facts = publication.facts;
	if (publication.hidingFollowing) {
		const chain: StreamNote[] = [];
		for (let current: StreamNote | null | undefined = note; current; current = current.renote) {
			chain.push(current);
			if (current.reply) {
				chain.push(current.reply);
			}
		}
		if (chain.some(n => n.visibility === 'followers' && n.userId !== facts.userId)) {
			const following = await publication.hidingFollowing();
			facts = { ...facts, following: new Map([...following].map(id => [id, { withReplies: false }])) };
		}
	}
	const filtered = hideStreamNote(note, facts, ports.now());
	if (filtered && facts.userId !== null && isPureRenoteView(filtered) && filtered.renote && Object.keys(filtered.renote.reactions ?? {}).length > 0) {
		filtered.renote.myReaction = await ports.reaction(filtered.renote);
	}
	return filtered;
}

export function createSelectionChannel(name: Selection, ports: StreamPorts): StreamChannelDefinition {
	return {
		requireCredential: name === 'antenna', kind: name === 'antenna' ? 'read:account' : null, shouldShare: false,
		async create({ params, send }) {
			const reader = ports.selection;
			const id = params[name === 'userList' ? 'listId' : name === 'roleTimeline' ? 'roleId' : 'antennaId'];
			const userId = ports.facts().userId;
			if (!reader || typeof id !== 'string') {
				return null;
			}
			if (name === 'roleTimeline' ? !await reader.roleAvailable(id) : userId === null || !await (name === 'userList' ? reader.ownsList(id, userId) : reader.ownsAntenna(id, userId))) {
				return null;
			}
			let memberships: ReadonlyMap<string, { withReplies: boolean | undefined }> = new Map();
			let disposed = false;
			const cancel = name === 'userList' ? ports.repeat?.(async () => {
				const value = await reader.listMemberships(id);
				if (!disposed) {
					memberships = value;
				}
			}, 5000) : undefined;
			return {
				dispose() {
					disposed = true;
					cancel?.();
				},
				async publish(publication) {
					const { channel, message, facts } = publication;
					if (name === 'userList' && channel === `userListStream:${id}` && object(message) && typeof message.type === 'string') {
						send(message.type, message.body);
						return;
					}
					const expected = name === 'userList' ? 'notesStream' : `${name === 'antenna' ? 'antennaStream' : 'roleTimelineStream'}:${id}`;
					if (channel !== expected || !object(message)) {
						return;
					}
					if (name === 'roleTimeline' && !await reader.roleAvailable(id)) {
						return;
					}
					if (name !== 'userList' && message.type !== 'note') {
						if (typeof message.type === 'string') {
							send(message.type, message.body);
						}
						return;
					}
					let note: StreamNote;
					if (name === 'antenna') {
						if (!object(message.body) || typeof message.body.id !== 'string') {
							return;
						}
						const packed = await ports.repack(message.body.id);
						if (!packed) {
							return;
						}
						note = packed as StreamNote;
					} else {
						note = (name === 'userList' ? message : message.body) as StreamNote;
					}
					if (name === 'userList') {
						if (note.channelId || (params.withFiles && !note.fileIds?.length) || !memberships.has(note.userId) || !noteVisible(note, facts)) {
							return;
						}
						if (note.reply) {
							if (memberships.get(note.userId)?.withReplies) {
								if (note.reply.visibility === 'followers' && !facts.following.has(note.reply.userId)) {
									return;
								}
							} else if (note.reply.userId !== facts.userId && note.userId !== facts.userId && note.reply.userId !== note.userId) {
								return;
							}
						}
						if (isPureRenoteView(note) && !(params.withRenotes ?? true)) {
							return;
						}
					} else if (name === 'roleTimeline') {
						if (note.visibility !== 'public' || (facts.userId === null && [note, note.reply, note.renote].some(n => n?.user.requireSigninToViewContents))) {
							return;
						}
					} else if (!noteVisible(note, facts)) {
						return;
					}
					if (noteMuted(note, facts)) {
						return;
					}
					const filtered = await selectedNote(note, publication, ports);
					if (filtered) {
						send('note', filtered);
					}
				},
			};
		},
	};
}
