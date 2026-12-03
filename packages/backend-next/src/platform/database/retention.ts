/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { IsNull, MoreThan } from 'typeorm';
import { MiRetentionAggregation, MiUser } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { RetentionDependencies } from '../../modules/retention/public.js';
export function createRetentionStore(manager: EntityManager) {
	const records = manager.getRepository(MiRetentionAggregation);
	const users = manager.getRepository(MiUser);
	return {
		pastRecords: after => records.findBy({ createdAt: MoreThan(after) }),
		registeredUsers: async afterId => (await users.find({ select: { id: true }, where: { host: IsNull(), id: MoreThan(afterId) } })).map(row => row.id),
		activeUsers: async after => (await users.find({ select: { id: true }, where: { host: IsNull(), lastActiveDate: MoreThan(after) } })).map(row => row.id),
		insert: async row => {
			await records.insert(row);
		},
		update: async (id, change) => {
			await records.update(id, change);
		},
		isDuplicate: error => typeof error === 'object' && error !== null && 'code' in error && error.code === '23505',
	} satisfies Pick<RetentionDependencies, 'pastRecords' | 'registeredUsers' | 'activeUsers' | 'insert' | 'update' | 'isDuplicate'>;
}
export async function readRetention(manager: EntityManager) {
	const records = await manager.getRepository(MiRetentionAggregation).find({ order: { id: 'DESC' }, take: 30 });
	return records.map(record => ({ createdAt: record.createdAt.toISOString(), users: record.usersCount, data: record.data }));
}
