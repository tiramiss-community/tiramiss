/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiPoll, MiRenoteMuting } from 'backend-upstream/entities';
import { Brackets } from 'typeorm';
import { createTimelineNoteQuery, readActiveMutedChannels } from './fanout-timeline.js';
import { applyBaseNoteFilters } from './note-query-filters.js';
import { noteFactsFromRow } from './note-reader.js';
import type { PublicTimelinePorts } from '../../modules/note/public.js';
import type { EntityManager } from 'typeorm';

export function createPublicTimelineReader(manager: EntityManager, createdAtFromId: (id: string) => number, now: () => number): Pick<PublicTimelinePorts, 'readDb'> {
	return {
		async readDb(timeline, input, page, settings, viewerId) {
			const query = createTimelineNoteQuery(manager).where("note.visibility = 'public'")
				.andWhere('note.channelId IS NULL')
				.orderBy('note.id', page.order)
				.limit(input.limit);
			if (page.sinceId) {
				query.andWhere('note.id > :sinceId', { sinceId: page.sinceId });
			}
			if (page.untilId) {
				query.andWhere('note.id < :untilId', { untilId: page.untilId });
			}
			if (timeline === 'local' || (viewerId === null && settings.ugcVisibilityForVisitor === 'local')) {
				query.andWhere('note.userHost IS NULL');
			}
			if (viewerId === null && settings.ugcVisibilityForVisitor === 'none') {
				query.andWhere('1 = 0');
			}
			applyBaseNoteFilters(query, manager, settings.blockedHosts, viewerId);
			if (viewerId !== null) {
				const mutedRenotes = manager.getRepository(MiRenoteMuting).createQueryBuilder('renoteMuting').select('renoteMuting.muteeId')
					.where('renoteMuting.muterId = :viewerId');
				// QueryService defines a muted renote through text alone, including file and poll quotes with null text.
				query.andWhere(new Brackets(qb => qb.where('note.renoteId IS NULL').orWhere('note.text IS NOT NULL')
					.orWhere(`note.userId NOT IN (${mutedRenotes.getQuery()})`)));
				if (timeline === 'local') {
					// LTL's database path lists active mutes. The fanout cache retains expired rows until cleanup.
					const mutedChannels = await readActiveMutedChannels(manager, viewerId, now());
					if (mutedChannels.length > 0) {
						query.andWhere(new Brackets(qb => qb.where('note.renoteChannelId IS NULL')
							.orWhere('note.renoteChannelId NOT IN (:...mutedChannels)', { mutedChannels })));
					}
				}
			}

			if (input.withFiles) {
				query.andWhere("note.fileIds != '{}'");
			}
			if (timeline === 'local' && !input.withReplies) {
				query.andWhere(new Brackets(qb => qb.where('note.replyId IS NULL').orWhere('note.replyUserId = note.userId')));
			}
			if (timeline === 'global' && !input.withRenotes) {
				const polls = manager.getRepository(MiPoll).createQueryBuilder('poll').select('1').where('poll.noteId = note.id');
				query.andWhere(new Brackets(qb => qb.where('note.renoteId IS NULL')
					.orWhere('note.text IS NOT NULL').orWhere("note.fileIds != '{}'").orWhere(`EXISTS (${polls.getQuery()})`)));
			}

			return (await query.getMany()).map(row => noteFactsFromRow(row, createdAtFromId));
		},
	};
}
