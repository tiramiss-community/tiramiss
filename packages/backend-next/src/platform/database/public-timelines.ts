/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiBlocking, MiChannelMuting, MiMuting, MiNote, MiPoll, MiRenoteMuting, MiUserProfile } from 'backend-upstream/entities';
import { Brackets, IsNull, MoreThan } from 'typeorm';
import { noteFactsFromRow } from './note-reader.js';
import { settleAll } from '../settle-all.js';
import type { PublicTimelinePorts } from '../../modules/note/public.js';
import type { EntityManager } from 'typeorm';

type IdSetReader = { fetch(userId: string): Promise<ReadonlySet<string>> };

export function createPublicTimelineReader(manager: EntityManager, createdAtFromId: (id: string) => number, caches: {
	muted: IdSetReader;
	renoteMuted: IdSetReader;
	channels: IdSetReader;
}, now: () => number): Pick<PublicTimelinePorts, 'readDb' | 'readCandidates' | 'viewerFilters'> {
	const notes = manager.getRepository(MiNote);
	const profiles = manager.getRepository(MiUserProfile);
	const blockings = manager.getRepository(MiBlocking);
	const baseQuery = () => notes.createQueryBuilder('note')
		.innerJoinAndSelect('note.user', 'author')
		.leftJoinAndSelect('note.reply', 'reply')
		.leftJoinAndSelect('note.renote', 'renote')
		.leftJoinAndSelect('reply.user', 'replyAuthor')
		.leftJoinAndSelect('renote.user', 'renoteAuthor');

	return {
		async readDb(timeline, input, page, settings, viewerId) {
			const query = baseQuery().where("note.visibility = 'public'")
				.andWhere('note.channelId IS NULL')
				.andWhere('author.isSuspended = FALSE')
				.orderBy('note.id', page.order)
				.limit(input.limit);
			for (const user of ['replyAuthor', 'renoteAuthor']) {
				query.andWhere(new Brackets(qb => qb.where(`${user}.id IS NULL`).orWhere(`${user}.isSuspended = FALSE`)));
			}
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
			if (settings.blockedHosts.length > 0) {
				query.setParameter('blockedHosts', settings.blockedHosts.flatMap(host => [host, `%.${host}`]));
				for (const actor of ['user', 'replyUser', 'renoteUser']) {
					query.andWhere(new Brackets(qb => qb.where(`note.${actor}Id IS NULL`)
						.orWhere(`note.${actor}Host IS NULL`)
						.orWhere(`note.${actor}Host NOT ILIKE ALL(ARRAY[:...blockedHosts])`)));
				}
			}

			if (viewerId !== null) {
				const muted = manager.getRepository(MiMuting).createQueryBuilder('muting').select('muting.muteeId')
					.where('muting.muterId = :viewerId');
				const blocked = blockings.createQueryBuilder('blocking').select('blocking.blockerId')
					.where('blocking.blockeeId = :viewerId');
				const mutedInstances = profiles.createQueryBuilder('profile').select('profile.mutedInstances')
					.where('profile.userId = :viewerId');
				for (const alias of ['note', 'renote']) {
					for (const actor of ['user', 'replyUser', 'renoteUser']) {
						const id = `${alias}.${actor}Id`;
						const host = `${alias}.${actor}Host`;
						query.andWhere(new Brackets(qb => qb.where(`${id} IS NULL`).orWhere(
							`(${id} NOT IN (${muted.getQuery()}) AND ${id} NOT IN (${blocked.getQuery()}))`,
						)));
						query.andWhere(new Brackets(qb => qb.where(`${host} IS NULL`).orWhere(`NOT ((${mutedInstances.getQuery()})::jsonb ? ${host})`)));
					}
				}

				const mutedRenotes = manager.getRepository(MiRenoteMuting).createQueryBuilder('renoteMuting').select('renoteMuting.muteeId')
					.where('renoteMuting.muterId = :viewerId');
				// QueryService defines a muted renote through text alone, including file and poll quotes with null text.
				query.andWhere(new Brackets(qb => qb.where('note.renoteId IS NULL').orWhere('note.text IS NOT NULL')
					.orWhere(`note.userId NOT IN (${mutedRenotes.getQuery()})`)));
				query.setParameter('viewerId', viewerId);
				if (timeline === 'local') {
					// LTL's database path lists active mutes. The fanout cache retains expired rows until cleanup.
					const mutedChannels = (await manager.getRepository(MiChannelMuting).find({
						where: [{ userId: viewerId, expiresAt: IsNull() }, { userId: viewerId, expiresAt: MoreThan(new Date(now())) }],
						select: { channelId: true },
					})).map(row => row.channelId);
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
		async readCandidates(ids) {
			const rows = await baseQuery().where('note.id IN (:...ids)', { ids }).getMany();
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
				blockings.findBy({ blockeeId: viewerId }),
				profiles.findOneByOrFail({ userId: viewerId }),
				caches.channels.fetch(viewerId),
			]);
			return {
				muted, renoteMuted, blocking: new Set(blocking.map(row => row.blockerId)),
				mutedInstances: new Set(profile.mutedInstances), mutedChannels,
			};
		},
	};
}
