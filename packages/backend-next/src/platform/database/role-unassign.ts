/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiRole, MiRoleAssignment, MiUser } from 'backend-upstream/entities';
import { createTransactionRunner } from './transaction-runner.js';
import { readRoleAuthorizationFacts } from './role-authorization-facts.js';
import { roleDefinition } from './role-mapping.js';
import { appendModerationLog } from './moderation-log.js';
import type { DataSource } from 'typeorm';
import type { RoleUnassignScope } from '../../modules/role/public.js';

export function createRoleUnassignTransactions(source: DataSource, ids: { createdAtFromId(id: string): number; newId(atMs: number): string }) {
	return createTransactionRunner<RoleUnassignScope>(source, (manager, { assertActive }) => ({
		authorizationFacts: { read: actorId => {
			assertActive();
			return readRoleAuthorizationFacts(manager, actorId, ids.createdAtFromId);
		} },
		roles: {
			getForUpdate: async id => {
				assertActive();
				const row = await manager.getRepository(MiRole).findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
				return row === null ? null : roleDefinition(row);
			},
			touch: async (id, atMs) => {
				assertActive();
				await manager.getRepository(MiRole).update({ id }, { lastUsedAt: new Date(atMs) });
			},
		},
		users: { read: async id => {
			assertActive();
			return manager.getRepository(MiUser).findOne({ where: { id }, select: { username: true, host: true } });
		} },
		assignments: {
			read: async (roleId, userId) => {
				assertActive();
				const row = await manager.getRepository(MiRoleAssignment).findOne({ where: { roleId, userId }, lock: { mode: 'pessimistic_write' } });
				return row === null ? null : { id: row.id, roleId: row.roleId, userId: row.userId, expiresAtMs: row.expiresAt?.getTime() ?? null };
			},
			delete: async id => {
				assertActive();
				await manager.getRepository(MiRoleAssignment).delete({ id });
			},
		},
		auditLogs: { append: async entry => {
			assertActive();
			await appendModerationLog(manager, { ...entry, type: 'unassignRole' }, ids.newId);
		} },
	}));
}
