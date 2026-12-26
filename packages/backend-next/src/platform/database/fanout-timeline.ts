/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiBlocking, MiChannelMuting, MiNote, MiUserProfile } from 'backend-upstream/entities';
import { IsNull, MoreThan } from 'typeorm';
import { noteFactsFromRow } from './note-reader.js';
import { settleAll } from '../../application/settle-all.js';
import type { MiFanoutTimelinePorts } from '../../modules/note/public.js';
import type { EntityManager } from 'typeorm';

type IdSetReader = { fetch(userId: string): Promise<ReadonlySet<string>> };

export function createTimelineNoteQuery(manager: EntityManager) {
	return manager.getRepository(MiNote).createQueryBuilder('note')
		.innerJoinAndSelect('note.user', 'author')
		.leftJoinAndSelect('note.reply', 'reply')
		.leftJoinAndSelect('note.renote', 'renote')
		.leftJoinAndSelect('reply.user', 'replyAuthor')
		.leftJoinAndSelect('renote.user', 'renoteAuthor');
}

export async function readActiveMutedChannels(manager: EntityManager, viewerId: string, now: number): Promise<string[]> {
	return (await manager.getRepository(MiChannelMuting).find({
		where: [{ userId: viewerId, expiresAt: IsNull() }, { userId: viewerId, expiresAt: MoreThan(new Date(now)) }],
		select: { channelId: true },
	})).map(row => row.channelId);
}

export function createFanoutTimelineReader(manager: EntityManager, createdAtFromId: (id: string) => number, caches: {
	muted: IdSetReader;
	renoteMuted: IdSetReader;
	channels: IdSetReader;
}): Pick<MiFanoutTimelinePorts, 'readCandidates' | 'viewerFilters'> {
	return {
		async readCandidates(ids) {
			const rows = await createTimelineNoteQuery(manager).where('note.id IN (:...ids)', { ids }).getMany();
			return rows.map(row => ({
				note: noteFactsFromRow(row, createdAtFromId),
				user: row.user!,
				userId: row.userId,
				replyUserId: row.replyUserId,
				renoteUserId: row.renoteUserId,
				replyUserHost: row.replyUserHost,
				renoteUserHost: row.renoteUserHost,
				reply: row.reply ? { userId: row.reply.userId, author: row.reply.user ?? null } : null,
				renote: row.renote ? {
					userId: row.renote.userId, replyUserId: row.renote.replyUserId,
					renoteUserId: row.renote.renoteUserId, author: row.renote.user ?? null, channelId: row.renote.channelId,
				} : null,
			}));
		},
		async viewerFilters(viewerId) {
			const [muted, renoteMuted, blocking, profile, mutedChannels] = await settleAll([
				caches.muted.fetch(viewerId),
				caches.renoteMuted.fetch(viewerId),
				manager.getRepository(MiBlocking).findBy({ blockeeId: viewerId }),
				manager.getRepository(MiUserProfile).findOneByOrFail({ userId: viewerId }),
				caches.channels.fetch(viewerId),
			]);
			return {
				muted, renoteMuted, blocking: new Set(blocking.map(row => row.blockerId)),
				mutedInstances: new Set(profile.mutedInstances), mutedChannels,
			};
		},
	};
}
