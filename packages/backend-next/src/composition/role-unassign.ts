/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createUnassignRole } from '../modules/role/public.js';
import { createRoleUnassignTransactions } from '../platform/database/role-unassign.js';
import type { DataSource } from 'typeorm';

export function createRoleUnassignApplication(parts: {
	dataSource: DataSource;
	ids: { createdAtFromId(id: string): number; newId(atMs: number): string };
	invalidateAssignments(userId: string): void;
	publishInternalEvent(type: string, body: object): Promise<void>;
}) {
	return {
		unassignRole: createUnassignRole({
			transactions: createRoleUnassignTransactions(parts.dataSource, parts.ids),
			invalidateAssignments: parts.invalidateAssignments,
			publish: assignment => parts.publishInternalEvent('userRoleUnassigned', {
				id: assignment.id, roleId: assignment.roleId, userId: assignment.userId,
				expiresAt: assignment.expiresAtMs === null ? null : new Date(assignment.expiresAtMs).toISOString(),
			}),
			clock: Date.now,
		}),
	};
}
