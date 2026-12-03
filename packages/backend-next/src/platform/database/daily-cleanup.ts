/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { In, LessThan } from 'typeorm';
import { MiUserIp, MiAntenna, MiRoleAssignment } from 'backend-upstream/entities';
import { deleteOutdatedReversiGames } from './reversi-cleanup.js';
import type { EntityManager } from 'typeorm';
export function createDailyCleanupStore(manager: EntityManager, newId: (now: number) => string) {
	return {
		async deleteOldIps(before: Date) {
			await manager.getRepository(MiUserIp).delete({ createdAt: LessThan(before) });
		},
		async deactivateAntennas(before: Date) {
			await manager.getRepository(MiAntenna).update({ lastUsedAt: LessThan(before) }, { isActive: false });
		},
		async expiredRoleAssignmentIds(now: Date) {
			const assignments = await manager.getRepository(MiRoleAssignment).createQueryBuilder('assign')
				.where('assign.expiresAt IS NOT NULL').andWhere('assign.expiresAt < :now', { now }).getMany();
			return assignments.map(assignment => assignment.id);
		},
		async deleteRoleAssignments(ids: string[]) {
			await manager.getRepository(MiRoleAssignment).delete({ id: In(ids) });
		},
		async deleteUnstartedGames(before: number) {
			await deleteOutdatedReversiGames(manager, newId(before));
		},
	};
}
