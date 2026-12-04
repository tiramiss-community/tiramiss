/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiUserList, MiUserListMembership } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { UserListPorts } from '../../modules/user-list/public.js';

export function createUserListStore(manager: EntityManager): Pick<UserListPorts, 'count' | 'find' | 'insert' | 'update' | 'delete' | 'memberIds'> {
	const lists = manager.getRepository(MiUserList);
	return {
		count: userId => lists.countBy({ userId }),
		find: (id, userId) => lists.findOneBy({ id, ...(userId === undefined ? {} : { userId }) }),
		async insert(row) {
			await lists.insert(row);
			return lists.findOneByOrFail({ id: row.id });
		},
		async update(id, change) {
			await lists.update(id, change);
		},
		async delete(id) {
			await lists.delete(id);
		},
		async memberIds(userListId) {
			return (await manager.getRepository(MiUserListMembership).find({ where: { userListId }, select: { userId: true } })).map(row => row.userId);
		},
	};
}
