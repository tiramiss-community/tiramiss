/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiFollowing, MiNote } from 'backend-upstream/entities';
import { Brackets } from 'typeorm';
import { applyBaseNoteFilters } from './note-query-filters.js';
import { noteFactsFromRow } from './note-reader.js';
import type { RelatedNotesPorts } from '../../modules/note/public.js';
import type { EntityManager } from 'typeorm';

export function createRelatedNotesReader(manager: EntityManager, createdAtFromId: (id: string) => number): Pick<RelatedNotesPorts, 'readNote' | 'readPage'> {
	const notes = manager.getRepository(MiNote);

	return {
		async readNote(id) {
			const row = await notes.findOneBy({ id });
			return row ? noteFactsFromRow(row, createdAtFromId) : null;
		},
		async readPage(kind, input, page, settings, viewerId) {
			const query = notes.createQueryBuilder('note')
				.innerJoin('note.user', 'author')
				.leftJoin('note.reply', 'reply')
				.leftJoin('note.renote', 'renote')
				.leftJoin('reply.user', 'replyAuthor')
				.leftJoin('renote.user', 'renoteAuthor')
				.orderBy('note.id', page.order)
				.limit(input.limit)
				.setParameter('noteId', input.noteId);

			switch (kind) {
				case 'replies':
					query.andWhere('note.replyId = :noteId');
					break;
				case 'children':
					query.andWhere(new Brackets(qb => qb.where('note.replyId = :noteId')
						.orWhere("note.renoteId = :noteId AND (note.text IS NOT NULL OR note.fileIds != '{}' OR note.hasPoll = TRUE)")));
					break;
				case 'renotes':
					query.andWhere('note.renoteId = :noteId');
					break;
			}

			if (page.sinceId) {
				query.andWhere('note.id > :sinceId', { sinceId: page.sinceId });
			}
			if (page.untilId) {
				query.andWhere('note.id < :untilId', { untilId: page.untilId });
			}

			if (viewerId === null) {
				query.andWhere("note.visibility IN ('public', 'home')");
				// QueryService does not apply the visitor's local-only setting to related notes.
				if (settings.ugcVisibilityForVisitor === 'none') {
					query.andWhere('1 = 0');
				}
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

			applyBaseNoteFilters(query, manager, settings.blockedHosts, viewerId);
			return (await query.getMany()).map(row => noteFactsFromRow(row, createdAtFromId));
		},
	};
}
