/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { In } from 'typeorm';
import { MiChannelFollowing, MiNote } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { ChannelFollowingPorts } from '../../modules/channel/follow.js';

export function createChannelFollowStore(manager: EntityManager): Pick<
	ChannelFollowingPorts,
	'insert' | 'delete' | 'list'
> & {
	read(userId: string): Promise<Set<string>>;
} {
	const repository = manager.getRepository(MiChannelFollowing);
	return {
		async insert(id, followerId, followeeId) {
			try {
				await repository.insert({ id, followerId, followeeId });
				return true;
			} catch (error) {
				if ((error as { code?: string }).code === '23505') {
					return false;
				}
				throw error;
			}
		},
		async delete(followerId, followeeId) {
			await repository.delete({ followerId, followeeId });
		},
		async list(userId, pagination, limit) {
			const query = repository
				.createQueryBuilder('following')
				.where('following.followerId = :userId', { userId })
				.orderBy('following.followeeId', pagination.order)
				.limit(limit);
			if (pagination.sinceId) {
				query.andWhere('following.followeeId > :sinceId', { sinceId: pagination.sinceId });
			}
			if (pagination.untilId) {
				query.andWhere('following.followeeId < :untilId', { untilId: pagination.untilId });
			}
			return (await query.getMany()).map((row) => row.followeeId);
		},
		async read(followerId) {
			return new Set(
				(await repository.find({ where: { followerId }, select: { followeeId: true } })).map((row) => row.followeeId),
			);
		},
	};
}

export async function readFollowedChannelPins(manager: EntityManager, ids: string[]): Promise<void> {
	if (ids.length) {
		await manager.getRepository(MiNote).findBy({ id: In(ids) });
	}
}
