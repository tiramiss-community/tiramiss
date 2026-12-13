/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiRole, MiRoleAssignment, MiUser } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { RoleAuthorizationFacts, RoleDefinition } from '../../modules/role/public.js';
import { AuthenticationFailed } from '../../modules/access/public.js';
import { roleDefinition } from './role-mapping.js';
import { readMeta } from './meta.js';

export async function readRoleAuthorizationFacts(
	manager: EntityManager,
	actorId: string,
	createdAtFromId: (id: string) => number,
): Promise<RoleAuthorizationFacts & { roles: readonly RoleDefinition[] }> {
	const user = await manager.getRepository(MiUser).findOneBy({ id: actorId });
	if (user === null) {
		// トークンの照合後にユーザーが消えた場合は、照合の失敗と同じ扱いにする。
		throw new AuthenticationFailed();
	}
	const instance = await readMeta(manager);
	const roles = await manager.getRepository(MiRole).find();
	const assignments = await manager.getRepository(MiRoleAssignment).findBy({ userId: actorId });
	return {
		user: {
			userId: user.id, host: user.host, createdAtMs: createdAtFromId(user.id),
			isSuspended: user.isSuspended, isLocked: user.isLocked, isBot: user.isBot,
			isCat: user.isCat, isExplorable: user.isExplorable,
			followersCount: user.followersCount, followingCount: user.followingCount, notesCount: user.notesCount,
		},
		instance: { rootUserId: instance.rootUserId, basePolicies: structuredClone(instance.policies) },
		roles: roles.map(roleDefinition),
		assignments: assignments.map(row => ({
			id: row.id, userId: row.userId, roleId: row.roleId, expiresAtMs: row.expiresAt?.getTime() ?? null,
		})),
	};
}
