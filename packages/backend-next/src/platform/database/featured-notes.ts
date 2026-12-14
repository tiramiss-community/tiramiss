/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiBlocking, MiNote } from 'backend-upstream/entities';
import { applyBaseNoteFilters } from './note-query-filters.js';
import { prepareJoinedNotePage } from './joined-note-page.js';
import type { MiFeaturedNotesPorts, MiUserFeaturedNotesPorts } from '../../modules/note/featured-notes.js';
import type { NoteMediaOptions } from './note-files.js';
import type { ActorEmojiCache } from '../actor-emoji-cache.js';
import type { EntityManager } from 'typeorm';
import type { Redis } from 'ioredis';

export function createFeaturedNoteReader(manager: EntityManager, redis: Redis, options: NoteMediaOptions, actorEmojis: ActorEmojiCache,
	muted: (viewerId: string) => Promise<ReadonlySet<string>>): Pick<MiFeaturedNotesPorts, 'readCandidates' | 'mutedOrBlocking'> & Pick<MiUserFeaturedNotesPorts, 'blocked' | 'muted'> {
	const notes = manager.getRepository(MiNote);
	const blockings = manager.getRepository(MiBlocking);
	const blocked = async (viewerId: string) => new Set((await blockings.findBy({ blockeeId: viewerId })).map(row => row.blockerId));

	return {
		blocked,
		muted,
		async mutedOrBlocking(viewerId) {
			const [mutes, blocks] = await Promise.all([muted(viewerId), blocked(viewerId)]);
			return new Set([...mutes, ...blocks]);
		},
		async readCandidates(ids, settings, guest) {
			const query = notes.createQueryBuilder('note')
				.where('note.id IN (:...ids)', { ids })
				.innerJoinAndSelect('note.user', 'author')
				.leftJoinAndSelect('note.reply', 'reply')
				.leftJoinAndSelect('note.renote', 'renote')
				.leftJoinAndSelect('reply.user', 'replyAuthor')
				.leftJoinAndSelect('renote.user', 'renoteAuthor')
				.leftJoinAndSelect('note.channel', 'channel');
			// Featured applies mute and incoming block only to the root's related users.
			applyBaseNoteFilters(query, manager, settings.blockedHosts, null);
			if (guest && settings.ugcVisibilityForVisitor === 'none') {
				query.andWhere('1 = 0');
			} else if (guest && settings.ugcVisibilityForVisitor === 'local') {
				query.andWhere('note.userHost IS NULL');
			}

			const rows = await query.getMany();
			const { roots, selected, reader } = prepareJoinedNotePage(rows, manager, redis, options, actorEmojis);
			return {
				candidates: roots.map((note, index) => {
					const row = rows[index];
					return {
						note,
						replyUserId: row.replyUserId ?? row.reply?.userId ?? null,
						renoteUserId: row.renoteUserId ?? row.renote?.userId ?? null,
						hasJoinedReply: row.reply != null,
						joinedRenote: row.renote ? selected.get(row.renote.id) ?? null : null,
					};
				}),
				reader,
			};
		},
	};
}
