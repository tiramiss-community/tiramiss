/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput, requireCredential } from '../access/public.js';
import { RoleNotFound } from './errors.js';
import { roleAccessFacts } from './access.js';
import { prepareRoleInput, roleInputProperties } from './input.js';
import type { AccessRequest } from '../access/public.js';
import type { RoleAuthorizationFacts, RoleChanges, RoleDefinition, RolePatch } from './update-contract.js';
import type { RoleShowData } from './show-role.js';
import type { RoleEvaluation } from './evaluation.js';
import type { TransactionRunner } from '../../application/transaction.js';

const createProperties = Object.fromEntries(Object.entries(roleInputProperties).filter(([key]) => key !== 'roleId'));
const parseCreate = compileInput<RolePatch>({
	type: 'object', properties: { ...createProperties, isExplorable: { type: 'boolean', default: false } },
	required: ['name', 'description', 'color', 'iconUrl', 'target', 'condFormula', 'isPublic', 'isModerator', 'isAdministrator', 'asBadge', 'canEditMembersByModerator', 'displayOrder', 'policies'],
});
const parseList = compileInput<object>({ type: 'object', properties: {}, required: [] });

export interface RoleCrudScope {
	authorizationFacts: { read(actorId: string): Promise<RoleAuthorizationFacts> };
	roles: {
		create(patch: RolePatch, occurredAtMs: number): Promise<RoleShowData>;
		getForUpdate(roleId: string): Promise<RoleDefinition | null>;
		delete(roleId: string): Promise<void>;
	};
	auditLogs: { append(entry: { actorId: string; operation: 'createRole' | 'deleteRole'; role: RoleDefinition; occurredAtMs: number }): Promise<void> };
}

export function createRoleCrud(dependencies: {
	transactions: TransactionRunner<RoleCrudScope>;
	authorizationFacts: { read(actorId: string): Promise<RoleAuthorizationFacts> };
	roles: { listAdmin(atMs: number): Promise<RoleShowData[]> };
	changes: RoleChanges;
	publish(type: 'roleCreated' | 'roleDeleted', role: RoleDefinition): Promise<void>;
	clock(): number;
}) {
	async function notify(role: RoleDefinition, type: 'roleCreated' | 'roleDeleted', evaluation: RoleEvaluation): Promise<void> {
		const change = { kind: 'role-definitions-changed' as const, roleId: role.id };
		// 保存と監査のcommit後は、通知障害で確定済み操作を失敗へ戻さない。
		try {
			evaluation.invalidate({ kind: 'roles' });
		} catch {}
		try {
			dependencies.changes.invalidateLocal(change);
		} catch {}
		try {
			await dependencies.changes.publish(change);
		} catch {}
		try {
			await dependencies.publish(type, role);
		} catch {}
	}

	return {
		async createRole(access: AccessRequest, input: unknown, evaluation: RoleEvaluation): Promise<RoleShowData> {
			const actor = requireCredential(access.credential);
			// 入力は認可後に検証するが、ロック待ち中の呼出元による変更は取り込まない。
			const snapshot = prepareRoleInput(input, 'create');
			const created = await dependencies.transactions.run(async tx => {
				access.authorizeFacts(roleAccessFacts(actor.userId, await tx.authorizationFacts.read(actor.userId), evaluation.atMs));
				const patch = parseCreate(snapshot());
				const occurredAtMs = dependencies.clock();
				const data = await tx.roles.create(patch, occurredAtMs);
				await tx.auditLogs.append({ actorId: actor.userId, operation: 'createRole', role: data.role, occurredAtMs });
				return data;
			});
			await notify(created.role, 'roleCreated', evaluation);
			return created;
		},
		async deleteRole(access: AccessRequest, input: unknown, evaluation: RoleEvaluation): Promise<void> {
			const actor = requireCredential(access.credential);
			const readInput = prepareRoleInput(input, 'show');
			const deleted = await dependencies.transactions.run(async tx => {
				access.authorizeFacts(roleAccessFacts(actor.userId, await tx.authorizationFacts.read(actor.userId), evaluation.atMs));
				const { roleId } = readInput();
				const role = await tx.roles.getForUpdate(roleId);
				if (role === null) {
					throw new RoleNotFound();
				}
				await tx.roles.delete(roleId);
				await tx.auditLogs.append({ actorId: actor.userId, operation: 'deleteRole', role, occurredAtMs: dependencies.clock() });
				return role;
			});
			await notify(deleted, 'roleDeleted', evaluation);
		},
		async listAdminRoles(access: AccessRequest, input: unknown, evaluation: RoleEvaluation): Promise<RoleShowData[]> {
			const actor = requireCredential(access.credential);
			access.authorizeFacts(roleAccessFacts(actor.userId, await dependencies.authorizationFacts.read(actor.userId), evaluation.atMs));
			parseList(input);
			return dependencies.roles.listAdmin(evaluation.atMs);
		},
	};
}
