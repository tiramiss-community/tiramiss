/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiBlocking, MiFollowing, MiMuting, MiUserProfile } from 'backend-upstream/entities';
import { Brackets } from 'typeorm';
import type { MiNote } from 'backend-upstream/entities';
import type { EntityManager, SelectQueryBuilder } from 'typeorm';

export function applyBaseNoteFilters(query: SelectQueryBuilder<MiNote>, manager: EntityManager, blockedHosts: readonly string[], viewerId: string | null, { excludeSuspended = true }: { excludeSuspended?: boolean } = {}): void {
	if (blockedHosts.length > 0) {
		query.setParameter('blockedHosts', blockedHosts.flatMap(host => [host, `%.${host}`]));
		for (const actor of ['user', 'replyUser', 'renoteUser']) {
			query.andWhere(new Brackets(qb => qb.where(`note.${actor}Id IS NULL`)
				.orWhere(`note.${actor}Host IS NULL`)
				.orWhere(`note.${actor}Host NOT ILIKE ALL(ARRAY[:...blockedHosts])`)));
		}
	}

	if (excludeSuspended) {
		query.andWhere('author.isSuspended = FALSE');
		for (const user of ['replyAuthor', 'renoteAuthor']) {
			query.andWhere(new Brackets(qb => qb.where(`${user}.id IS NULL`).orWhere(`${user}.isSuspended = FALSE`)));
		}
	}
	if (viewerId !== null) {
		const muted = manager.getRepository(MiMuting).createQueryBuilder('muting').select('muting.muteeId')
			.where('muting.muterId = :viewerId');
		const blocked = manager.getRepository(MiBlocking).createQueryBuilder('blocking').select('blocking.blockerId')
			.where('blocking.blockeeId = :viewerId');
		const mutedInstances = manager.getRepository(MiUserProfile).createQueryBuilder('profile').select('profile.mutedInstances')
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

		query.setParameter('viewerId', viewerId);
	}
}

export function applyNoteVisibility(query: SelectQueryBuilder<MiNote>, manager: EntityManager, visitorVisibility: 'all' | 'local' | 'none', viewerId: string | null): void {
	if (viewerId === null) {
		query.andWhere("note.visibility IN ('public', 'home')");
		if (visitorVisibility === 'none') {
			query.andWhere('1 = 0');
		}
		return;
	}

	const following = manager.getRepository(MiFollowing).createQueryBuilder('following')
		.select('following.followeeId').where('following.followerId = :viewerId');
	query.andWhere(new Brackets(qb => qb.where("note.visibility IN ('public', 'home')")
		.orWhere('note.userId = :viewerId')
		.orWhere(':viewers <@ note.visibleUserIds')
		.orWhere(':viewers <@ note.mentions')
		.orWhere(`note.visibility = 'followers' AND (note.replyUserId = :viewerId OR note.userId IN (${following.getQuery()}))`)))
		.setParameters({ viewerId, viewers: [viewerId] });
}
