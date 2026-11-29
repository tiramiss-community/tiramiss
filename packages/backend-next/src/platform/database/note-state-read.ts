/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { In } from 'typeorm';
import { MiEmoji, MiFollowing, MiNote, MiNoteFavorite, MiNoteThreadMuting, MiUser } from 'backend-upstream/entities';
import { createHostRules } from '../../modules/federation/public.js';
import { mergeReactions } from '../../modules/note/public.js';
import { readMeta } from './meta.js';
import type { EntityManager } from 'typeorm';
import type { Redis } from 'ioredis';
import type { NoteStateReadPorts } from '../../modules/note-state-read/public.js';

export function createNoteStateReadStore(manager: EntityManager, redis: Redis, localHost: string): NoteStateReadPorts {
	return {
		async readActor(id) {
			const user = await manager.getRepository(MiUser).findOneByOrFail({ id });
			return { isSuspended: user.isSuspended, isModerator: false, isAdministrator: false };
		},
		readStateNote: id => manager.getRepository(MiNote).findOneOrFail({ where: { id }, select: { id: true, threadId: true } }),
		hasFavorite: (userId, noteId) => manager.getRepository(MiNoteFavorite).existsBy({ userId, noteId }),
		hasThreadMute: (userId, threadId) => manager.getRepository(MiNoteThreadMuting).existsBy({ userId, threadId }),
		readSettings: () => readMeta(manager),
		readDeltaNotes: ids => manager.getRepository(MiNote).find({ where: { id: In([...ids]) }, select: { id: true, userId: true, userHost: true, visibility: true, visibleUserIds: true, replyUserId: true, mentions: true, reactions: true } }),
		async readViewer(id, authorIds) {
			const [user, following] = await Promise.all([
				manager.getRepository(MiUser).findOneByOrFail({ id }),
				authorIds.length ? manager.getRepository(MiFollowing).find({ where: { followerId: id, followeeId: In([...authorIds]) }, select: { followeeId: true } }) : [],
			]);
			return { host: user.host, followedAuthorIds: new Set(following.map(row => row.followeeId)) };
		},
		async readDeltaMaterials(ids, notes, buffering) {
			const buffered = new Map<string, Record<string, number>>();
			if (buffering) {
				const pipeline = redis.pipeline();
				for (const id of ids) {
					pipeline.hgetall(`reactionsBufferDeltas:${id}`).zrange(`reactionsBufferPairs:${id}`, 0, -1);
				}
				const results = await pipeline.exec();
				if (!results || results.some(([error]) => error !== null)) {
					throw new Error('NOTE_REACTIONS_UNAVAILABLE');
				}
				for (const [index, id] of ids.entries()) {
					buffered.set(id, Object.fromEntries(Object.entries(results[index * 2][1] as Record<string, string>).map(([name, count]) => [name, parseInt(count)])));
				}
			}
			const rules = createHostRules(localHost);
			const requests = notes.flatMap(note => Object.keys(mergeReactions(note.reactions, buffered.get(note.id) ?? {})).flatMap(reaction => {
				if (!reaction.startsWith(':') || !reaction.includes('@') || reaction.includes('@.')) {
					return [];
				}
				const match = reaction.replaceAll(':', '').match(/^([-\w]+)(?:@([\w.-]+))?$/);
				const host = match ? rules.emojiHost(match[2], note.userHost) : null;
				return match && host !== null ? [{ name: match[1], host }] : [];
			}));
			const unique = [...new Map(requests.map(request => [JSON.stringify([request.host, request.name]), request])).values()];
			const emojis: MiEmoji[] = [];
			for (let offset = 0; offset < unique.length; offset += 256) {
				emojis.push(...await manager.getRepository(MiEmoji).findBy(unique.slice(offset, offset + 256)));
			}
			return { buffered, localHost, emojiUrls: new Map(emojis.map(emoji => [`${emoji.name}@${emoji.host}`, emoji.publicUrl || emoji.originalUrl])) };
		},
	};
}
