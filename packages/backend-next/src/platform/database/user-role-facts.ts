/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Any } from 'typeorm';
import { MiRole, MiRoleAssignment } from 'backend-upstream/entities';
import { roleDefinition } from './role-mapping.js';
import type { MiUser } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { RoleAssignment, RoleDefinition, UserRoleFacts } from '../../modules/role/public.js';

export interface MiUserRoleMaterials {
	roles: readonly RoleDefinition[];
	assignmentsByUser: ReadonlyMap<string, readonly RoleAssignment[]>;
}

export async function readUserRoleMaterials(manager: EntityManager, userIds: readonly string[]): Promise<MiUserRoleMaterials> {
	const roles = (await manager.getRepository(MiRole).find()).map(roleDefinition);
	const rows = await manager.getRepository(MiRoleAssignment).findBy({ userId: Any([...userIds]) });
	const assignmentsByUser = new Map<string, RoleAssignment[]>();
	for (const row of rows) {
		const assignments = assignmentsByUser.get(row.userId) ?? [];
		assignments.push({ id: row.id, userId: row.userId, roleId: row.roleId, expiresAtMs: row.expiresAt?.getTime() ?? null });
		assignmentsByUser.set(row.userId, assignments);
	}
	return { roles, assignmentsByUser };
}

export function userRoleFacts(user: MiUser, createdAtFromId: (id: string) => number): UserRoleFacts {
	return {
		userId: user.id, host: user.host, createdAtMs: createdAtFromId(user.id),
		isSuspended: user.isSuspended, isLocked: user.isLocked, isBot: user.isBot, isCat: user.isCat, isExplorable: user.isExplorable,
		followersCount: user.followersCount, followingCount: user.followingCount, notesCount: user.notesCount,
	};
}
