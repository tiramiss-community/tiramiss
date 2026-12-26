/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput, requireCredential } from '../access/public.js';
import { roleAccessFacts } from './access.js';
import { RoleNotFound } from './errors.js';
import type { AccessRequest } from '../access/public.js';
import type { RoleAuthorizationFacts, RoleDefinition } from './update-contract.js';
import type { RoleEvaluation } from './evaluation.js';
import type { TransactionRunner } from '../../application/transaction.js';
import type { RoleAssignment } from './model.js';

export class RoleMemberNotFound extends Error {}
export class RoleMemberEditingDenied extends Error {}
export class RoleNotAssigned extends Error {}

export interface RoleUnassignScope {
	authorizationFacts: { read(actorId: string): Promise<RoleAuthorizationFacts> };
	roles: {
		getForUpdate(roleId: string): Promise<RoleDefinition | null>;
		touch(roleId: string, atMs: number): Promise<void>;
	};
	users: { read(userId: string): Promise<{ username: string; host: string | null } | null> };
	assignments: {
		read(roleId: string, userId: string): Promise<RoleAssignment | null>;
		delete(id: string): Promise<void>;
	};
	auditLogs: { append(entry: { actorId: string; info: Record<string, unknown>; occurredAtMs: number }): Promise<void> };
}

const parseInput = compileInput<{ roleId: string; userId: string }>({
	type: 'object', properties: { roleId: { type: 'string', format: 'misskey:id' }, userId: { type: 'string', format: 'misskey:id' } },
	required: ['roleId', 'userId'],
});

export function createUnassignRole(dependencies: {
	transactions: TransactionRunner<RoleUnassignScope>;
	invalidateAssignments(userId: string): void;
	publish(assignment: RoleAssignment): Promise<void>;
	clock(): number;
}) {
	return async (access: AccessRequest, input: unknown, evaluation: RoleEvaluation): Promise<void> => {
		const actor = requireCredential(access.credential);
		const selected = input !== null && typeof input === 'object' && !Array.isArray(input)
			? Object.fromEntries(['roleId', 'userId'].filter(key => Object.hasOwn(input, key))
				.map(key => [key, (input as Record<string, unknown>)[key]]))
			: input;
		// 入力のコピー失敗も、資格・scopeの拒否より後に返す。
		let readInput: () => { roleId: string; userId: string };
		try {
			const snapshot = structuredClone(selected);
			readInput = () => parseInput(snapshot);
		} catch (error) {
			readInput = () => {
				throw error;
			};
		}
		const result = await dependencies.transactions.run(async tx => {
			const facts = roleAccessFacts(actor.userId, await tx.authorizationFacts.read(actor.userId), evaluation.atMs);
			access.authorizeFacts(facts);
			const { roleId, userId } = readInput();
			const role = await tx.roles.getForUpdate(roleId);
			if (role === null) {
				throw new RoleNotFound();
			}
			if (!role.canEditMembersByModerator && !facts.isAdministrator) {
				throw new RoleMemberEditingDenied();
			}
			const user = await tx.users.read(userId);
			if (user === null) {
				throw new RoleMemberNotFound();
			}
			const now = dependencies.clock();
			const assignment = await tx.assignments.read(roleId, userId);
			if (assignment === null) {
				throw new RoleNotAssigned();
			}
			await tx.assignments.delete(assignment.id);
			const expired = assignment.expiresAtMs !== null && assignment.expiresAtMs < now;
			// 本家は期限切れ行を削除してから通常Errorを投げ、HTTP 500を返す。削除のcommit後に同じエラーを返す。
			if (expired) {
				return { assignment, expired };
			}
			await tx.roles.touch(roleId, now);
			await tx.auditLogs.append({ actorId: actor.userId, occurredAtMs: now, info: {
				roleId, roleName: role.name, userId, userUsername: user.username, userHost: user.host,
			} });
			return { assignment, expired };
		});
		try {
			evaluation.invalidate({ kind: 'assignments', userId: result.assignment.userId });
		} catch {
			// commit済みの操作結果を維持する。
		}
		try {
			dependencies.invalidateAssignments(result.assignment.userId);
		} catch {
			// commit済みの操作結果を維持する。
		}
		if (result.expired) {
			throw new RoleNotAssigned();
		}
		// commit後の通知失敗は保存済みの解除・監査を失敗へ戻さない。
		try {
			await dependencies.publish(result.assignment);
		} catch {
			// commit済みの操作結果を維持する。
		}
	};
}
