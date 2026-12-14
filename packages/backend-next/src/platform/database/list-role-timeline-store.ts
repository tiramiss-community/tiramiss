/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiFollowing, MiPoll, MiRenoteMuting, MiRole, MiUser, MiUserList, MiUserListMembership } from 'backend-upstream/entities';
import { Brackets } from 'typeorm';
import { createTimelineNoteQuery, readActiveMutedChannels } from './fanout-timeline.js';
import { applyBaseNoteFilters } from './note-query-filters.js';
import { noteFactsFromRow } from './note-reader.js';
import type { MiNote } from 'backend-upstream/entities';
import type { EntityManager, SelectQueryBuilder } from 'typeorm';
import type { MiListRoleTimelinePorts } from '../../modules/note/list-role-timelines.js';

async function excludeMutedChannels(query: SelectQueryBuilder<MiNote>, manager: EntityManager, viewerId: string, now: number, fields: readonly ('channelId' | 'renoteChannelId')[]) {
	const mutedChannels = await readActiveMutedChannels(manager, viewerId, now);
	if (mutedChannels.length === 0) {
		return;
	}
	for (const field of fields) {
		query.andWhere(new Brackets(qb => qb.where(`note.${field} IS NULL`)
			.orWhere(`note.${field} NOT IN (:...mutedChannels)`, { mutedChannels })));
	}
}

export function createListRoleTimelineStore(manager: EntityManager, createdAtFromId: (id: string) => number): Pick<MiListRoleTimelinePorts, 'readActor' | 'ownsList' | 'readPublicRole' | 'readListDb' | 'readRoleNotes'> {
	return {
		readActor: id => manager.getRepository(MiUser).findOneOrFail({ where: { id }, select: { isSuspended: true } }),
		ownsList: (id, userId) => manager.getRepository(MiUserList).existsBy({ id, userId }),
		readPublicRole: id => manager.getRepository(MiRole).findOne({ where: { id, isPublic: true }, select: { isExplorable: true } }),
		async readListDb(input, page, limit, viewerId, blockedHosts, now) {
			const query = createTimelineNoteQuery(manager)
				.innerJoin(MiUserListMembership, 'membership', 'membership.userId = note.userId AND membership.userListId = :listId', { listId: input.listId })
				.where('note.channelId IS NULL')
				.andWhere(new Brackets(qb => qb.where('note.replyId IS NULL')
					.orWhere('note.replyUserId = note.userId')
					.orWhere('note.replyUserId = :viewerId')
					.orWhere('membership.withReplies = TRUE')))
				.orderBy('note.id', page.order)
				.limit(limit);
			if (page.sinceId) {
				query.andWhere('note.id > :sinceId', { sinceId: page.sinceId });
			}
			if (page.untilId) {
				query.andWhere('note.id < :untilId', { untilId: page.untilId });
			}

			const following = manager.getRepository(MiFollowing).createQueryBuilder('following').select('following.followeeId')
				.where('following.followerId = :viewerId');
			query.andWhere(new Brackets(qb => qb.where("note.visibility IN ('public','home')")
				.orWhere('note.userId = :viewerId')
				.orWhere(':viewerIds <@ note.visibleUserIds')
				.orWhere(':viewerIds <@ note.mentions')
				.orWhere(`(note.visibility = 'followers' AND (note.replyUserId = :viewerId OR note.userId IN (${following.getQuery()})))`)),
			{ viewerId, viewerIds: [viewerId] });
			applyBaseNoteFilters(query, manager, blockedHosts, viewerId);

			const mutedRenotes = manager.getRepository(MiRenoteMuting).createQueryBuilder('muting').select('muting.muteeId')
				.where('muting.muterId = :viewerId');
			query.andWhere(new Brackets(qb => qb.where('note.renoteId IS NULL')
				.orWhere('note.text IS NOT NULL').orWhere(`note.userId NOT IN (${mutedRenotes.getQuery()})`)));
			await excludeMutedChannels(query, manager, viewerId, now, ['renoteChannelId']);

			const polls = manager.getRepository(MiPoll).createQueryBuilder('poll').select('1').where('poll.noteId = note.id');
			const exemptions = [
				[input.includeMyRenotes, 'note.userId != :viewerId'],
				[input.includeRenotedMyNotes, 'note.renoteUserId != :viewerId'],
				[input.includeLocalRenotes, 'note.renoteUserHost IS NOT NULL'],
				[input.withRenotes, 'note.renoteId IS NULL'],
			] as const;
			for (const [included, exemption] of exemptions) {
				if (!included) {
					query.andWhere(new Brackets(qb => qb.where('note.renoteId IS NULL').orWhere(exemption)
						.orWhere('note.text IS NOT NULL').orWhere("note.fileIds != '{}'").orWhere(`EXISTS (${polls.getQuery()})`)));
				}
			}
			if (input.withFiles) {
				query.andWhere("note.fileIds != '{}'");
			}
			return (await query.getMany()).map(row => noteFactsFromRow(row, createdAtFromId));
		},
		async readRoleNotes(ids, viewerId, blockedHosts, now) {
			const query = createTimelineNoteQuery(manager)
				.where('note.id IN (:...ids)', { ids })
				.andWhere("note.visibility = 'public'")
				.orderBy('note.id', 'DESC');
			await excludeMutedChannels(query, manager, viewerId, now, ['channelId', 'renoteChannelId']);
			applyBaseNoteFilters(query, manager, blockedHosts, viewerId);
			return (await query.getMany()).map(row => noteFactsFromRow(row, createdAtFromId));
		},
	};
}
