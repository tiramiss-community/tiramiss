/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiUser, MiUserList, MiUserListFavorite, MiUserListMembership } from 'backend-upstream/entities';
import { In } from 'typeorm';
import type { EntityManager } from 'typeorm';
import type { UserListBrowsePorts } from '../../modules/user-list/browse.js';

export function createUserListBrowseStore(manager: EntityManager): Omit<UserListBrowsePorts, 'readActor' | 'newId' | 'createdAtFromId'> {
	const lists = manager.getRepository(MiUserList);
	const favorites = manager.getRepository(MiUserListFavorite);
	return {
		findUser: id => manager.getRepository(MiUser).findOne({ where: { id }, select: { id: true, host: true } }),
		findList: (id, ownerId) => lists.findOneBy({ id, ...(ownerId === null ? { isPublic: true } : { userId: ownerId }) }),
		list: (userId, publicOnly) => lists.findBy({ userId, ...(publicOnly ? { isPublic: true } : {}) }),
		async members(ids) {
			const result = new Map<string, string[]>(ids.map(id => [id, []]));
			if (ids.length === 0) {
				return result;
			}
			const rows = await manager.getRepository(MiUserListMembership).find({ where: { userListId: In(ids) }, select: { userListId: true, userId: true } });
			for (const row of rows) {
				result.get(row.userListId)!.push(row.userId);
			}
			return result;
		},
		countFavorites: userListId => favorites.countBy({ userListId }),
		findFavorite: (userListId, userId) => favorites.findOneBy({ userListId, userId }),
		async insertFavorite(row) {
			await favorites.insert(row);
		},
		async deleteFavorite(id) {
			await favorites.delete(id);
		},
	};
}
