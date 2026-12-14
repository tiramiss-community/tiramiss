/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiChannel } from 'backend-upstream/entities';
import { Brackets } from 'typeorm';
import { createTimelineNoteQuery, readActiveMutedChannels } from './fanout-timeline.js';
import { applyBaseNoteFilters } from './note-query-filters.js';
import { noteFactsFromRow } from './note-reader.js';
import type { MiChannelTimelinePorts } from '../../modules/note/channel-timeline.js';
import type { EntityManager } from 'typeorm';

export function createChannelTimelineReader(manager: EntityManager, createdAtFromId: (id: string) => number): Pick<MiChannelTimelinePorts, 'channelExists' | 'readDb'> {
	const channels = manager.getRepository(MiChannel);
	return {
		channelExists: id => channels.existsBy({ id }),
		async readDb(channelId, page, limit, settings, viewerId, now) {
			const query = createTimelineNoteQuery(manager)
				.where('note.channelId = :channelId', { channelId })
				.orderBy('note.id', page.order)
				.limit(limit);
			if (page.sinceId) {
				query.andWhere('note.id > :sinceId', { sinceId: page.sinceId });
			}
			if (page.untilId) {
				query.andWhere('note.id < :untilId', { untilId: page.untilId });
			}
			applyBaseNoteFilters(query, manager, settings.blockedHosts, viewerId);
			if (viewerId === null) {
				if (settings.ugcVisibilityForVisitor === 'none') {
					query.andWhere('1 = 0');
				} else if (settings.ugcVisibilityForVisitor === 'local') {
					query.andWhere('note.userHost IS NULL');
				}
			} else {
				const mutedChannels = (await readActiveMutedChannels(manager, viewerId, now)).filter(id => id !== channelId);
				if (mutedChannels.length > 0) {
					query.andWhere(new Brackets(qb => qb.where('note.renoteChannelId IS NULL')
						.orWhere('note.renoteChannelId NOT IN (:...mutedChannels)', { mutedChannels })));
				}
			}
			return (await query.getMany()).map(note => noteFactsFromRow(note, createdAtFromId));
		},
	};
}
