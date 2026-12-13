/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiNote } from 'backend-upstream/entities';
import { readMeta } from './meta.js';
import { prepareJoinedNotePage } from './joined-note-page.js';
import type { EntityManager } from 'typeorm';
import type { Redis } from 'ioredis';
import type { ActorEmojiCache } from '../actor-emoji-cache.js';
import type { NoteMediaOptions } from './note-files.js';
import type { NotesListReader } from '../../modules/note/public.js';

export function createNotesListReader(manager: EntityManager, redis: Redis, options: NoteMediaOptions, actorEmojis?: Pick<ActorEmojiCache, 'remote'>): NotesListReader {
	return { async readPage(input, pagination, guest) {
		const query = manager.getRepository(MiNote).createQueryBuilder('note')
			.innerJoinAndSelect('note.user', 'user')
			.leftJoinAndSelect('note.reply', 'reply')
			.leftJoinAndSelect('note.renote', 'renote')
			.leftJoinAndSelect('reply.user', 'replyUser')
			.leftJoinAndSelect('renote.user', 'renoteUser')
			.where('note.visibility = :visibility', { visibility: 'public' })
			.andWhere('note.localOnly = FALSE')
			.orderBy('note.id', pagination.order)
			.limit(input.limit);
		if (pagination.sinceId) {
			query.andWhere('note.id > :sinceId', { sinceId: pagination.sinceId });
		}
		if (pagination.untilId) {
			query.andWhere('note.id < :untilId', { untilId: pagination.untilId });
		}
		if (input.local) {
			query.andWhere('note.userHost IS NULL');
		}
		if (guest) {
			const meta = await readMeta(manager);
			if (meta.ugcVisibilityForVisitor === 'none') {
				query.andWhere('1=0');
			} else if (meta.ugcVisibilityForVisitor === 'local') {
				query.andWhere('note.userHost IS NULL');
			}
		}
		if (input.reply !== undefined) {
			query.andWhere(input.reply ? 'note.replyId IS NOT NULL' : 'note.replyId IS NULL');
		}
		if (input.renote !== undefined) {
			query.andWhere(input.renote ? 'note.renoteId IS NOT NULL' : 'note.renoteId IS NULL');
		}
		if (input.withFiles !== undefined) {
			query.andWhere(input.withFiles ? "note.fileIds != '{}'" : "note.fileIds = '{}'");
		}
		if (input.poll !== undefined) {
			query.andWhere(input.poll ? 'note.hasPoll = TRUE' : 'note.hasPoll = FALSE');
		}
		return prepareJoinedNotePage(await query.getMany(), manager, redis, options, actorEmojis);
	} };
}
