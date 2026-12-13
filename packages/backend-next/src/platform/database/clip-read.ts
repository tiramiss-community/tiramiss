/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiClip, MiClipFavorite, MiClipNote, MiFollowing, MiNote } from 'backend-upstream/entities';
import { Brackets, In } from 'typeorm';
import { prepareJoinedNotePage } from './joined-note-page.js';
import { applyBaseNoteFilters } from './note-query-filters.js';
import type { MiClipReadPorts } from '../../modules/clip/read.js';
import type { PaginationPlan } from '../../modules/shared/pagination.js';
import type { NoteMediaOptions } from './note-files.js';
import type { ActorEmojiCache } from '../actor-emoji-cache.js';
import type { EntityManager, ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import type { Redis } from 'ioredis';

function applyPage<T extends ObjectLiteral>(query: SelectQueryBuilder<T>, page: PaginationPlan, limit: number) {
	const column = `${query.alias}.id`;
	if (page.sinceId) {
		query.andWhere(`${column} > :sinceId`, { sinceId: page.sinceId });
	}
	if (page.untilId) {
		query.andWhere(`${column} < :untilId`, { untilId: page.untilId });
	}
	return query.orderBy(column, page.order).limit(limit);
}

export function createClipReadStore(manager: EntityManager, redis: Redis, options: NoteMediaOptions,
	settings: () => Promise<{ ugcVisibilityForVisitor: 'none' | 'local' | 'all'; blockedHosts: readonly string[] }>,
	actorEmojis: Pick<ActorEmojiCache, 'remote'>,
): Pick<MiClipReadPorts, 'findPage' | 'findFavorites' | 'noteExists' | 'findPublicClipsForNote' | 'readClipNotes'> {
	const clips = manager.getRepository(MiClip);
	const favorites = manager.getRepository(MiClipFavorite);
	const memberships = manager.getRepository(MiClipNote);
	const notes = manager.getRepository(MiNote);

	return {
		findPage(userId, publicOnly, limit, page) {
			const query = clips.createQueryBuilder('clip').where('clip.userId = :userId', { userId });
			if (publicOnly) {
				query.andWhere('clip.isPublic = TRUE');
			}
			return applyPage(query, page, limit).getMany();
		},
		async findFavorites(userId) {
			const rows = await favorites.createQueryBuilder('favorite')
				.andWhere('favorite.userId = :userId', { userId })
				.leftJoinAndSelect('favorite.clip', 'clip')
				.getMany();
			return rows.map(row => row.clip!);
		},
		noteExists: id => notes.existsBy({ id }),
		async findPublicClipsForNote(noteId) {
			const rows = await memberships.findBy({ noteId });
			return clips.findBy({ id: In(rows.map(row => row.clipId)), isPublic: true });
		},
		async readClipNotes(input, page, viewerId) {
			const meta = await settings();
			const query = notes.createQueryBuilder('note')
				.innerJoin(MiClipNote, 'clipNote', 'clipNote.noteId = note.id')
				.innerJoinAndSelect('note.user', 'author')
				.leftJoinAndSelect('note.reply', 'reply')
				.leftJoinAndSelect('note.renote', 'renote')
				.leftJoinAndSelect('reply.user', 'replyAuthor')
				.leftJoinAndSelect('renote.user', 'renoteAuthor')
				.andWhere('clipNote.clipId = :clipId', { clipId: input.clipId });

			if (viewerId === null) {
				query.andWhere(meta.ugcVisibilityForVisitor === 'none' ? '1 = 0' : "note.visibility IN ('public', 'home')");
			} else {
				const following = manager.getRepository(MiFollowing).createQueryBuilder('following')
					.select('following.followeeId').where('following.followerId = :viewerId');
				query.andWhere(new Brackets(qb => qb.where("note.visibility IN ('public', 'home')")
					.orWhere('note.userId = :viewerId')
					.orWhere(':viewers <@ note.visibleUserIds')
					.orWhere(':viewers <@ note.mentions')
					.orWhere(`note.visibility = 'followers' AND (note.replyUserId = :viewerId OR note.userId IN (${following.getQuery()}))`)))
					.setParameters({ viewerId, viewers: [viewerId] });
			}

			// Owners must still be able to find clips containing notes by suspended users.
			applyBaseNoteFilters(query, manager, meta.blockedHosts, viewerId, { excludeSuspended: false });
			if (input.search != null) {
				// The pinned endpoint overwrites the same TypeORM parameter for each word.
				const lastWord = input.search.trim().split(' ').at(-1)!;
				const search = `%${lastWord.replace(/([\\%_])/g, '\\$1')}%`;
				query.andWhere(new Brackets(qb => qb.where('note.text ILIKE :search', { search }).orWhere('note.cw ILIKE :search')));
			}

			const rows = await applyPage(query, page, input.limit).getMany();
			const { roots, selected, reader } = prepareJoinedNotePage(rows, manager, redis, options, actorEmojis);
			return {
				rows: roots.map((note, index) => {
					const { reply, renote } = rows[index];
					return { note, hasJoinedReply: reply != null, joinedRenote: renote ? selected.get(renote.id) ?? null : null };
				}),
				reader,
			};
		},
	};
}
