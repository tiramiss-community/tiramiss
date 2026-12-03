/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiRole } from 'backend-upstream/entities';
import { createTransactionRunner } from './transaction-runner.js';
import { readRoleAuthorizationFacts } from './role-authorization-facts.js';
import { roleDefinition, rolePatchColumns } from './role-mapping.js';
import { appendModerationLog } from './moderation-log.js';
import { roleSnapshot } from './role-update-audit.js';
import type { DataSource } from 'typeorm';
import type { RoleCrudScope } from '../../modules/role/public.js';

export function createRoleCrudTransactions(source: DataSource, ids: { createdAtFromId(id: string): number; newId(atMs: number): string }) {
	return createTransactionRunner<RoleCrudScope>(source, (manager, { assertActive }) => {
		const roles = manager.getRepository(MiRole);
		return {
			authorizationFacts: { read: async actorId => {
				assertActive();
				return readRoleAuthorizationFacts(manager, actorId, ids.createdAtFromId);
			} },
			roles: {
				create: async (patch, atMs) => {
					assertActive();
					const id = ids.newId(atMs);
					await roles.insert({ ...rolePatchColumns(patch), id, updatedAt: new Date(atMs), lastUsedAt: new Date(atMs) });
					const row = await roles.findOneByOrFail({ id });
					return { role: roleDefinition(row), createdAtMs: ids.createdAtFromId(id), assignedCount: 0 };
				},
				getForUpdate: async id => {
					assertActive();
					const row = await roles.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
					return row === null ? null : roleDefinition(row);
				},
				delete: async id => {
					assertActive();
					await roles.delete({ id });
				},
			},
			auditLogs: { append: async entry => {
				assertActive();
				await appendModerationLog(manager, {
					actorId: entry.actorId, type: entry.operation, occurredAtMs: entry.occurredAtMs,
					info: { roleId: entry.role.id, role: roleSnapshot(entry.role) },
				}, ids.newId);
			} },
		};
	});
}
