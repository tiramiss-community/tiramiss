/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { AccessDenied, compileInput, requireCredential } from '../access/public.js';
import { planPagination } from '../shared/pagination.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { PaginationInput, PaginationPlan } from '../shared/pagination.js';
export type InviteOperation = 'create' | 'delete' | 'limit' | 'list';
export interface InviteRow {
	pendingUserId?: string | null; id: string; code: string; createdById: string | null; usedById: string | null; expiresAt: Date | null; usedAt: Date | null;
}
export interface InvitePorts {
	readActor(id: string, now: number): Promise<AccessFacts & { policies: { canInvite: boolean; inviteLimit: number; inviteLimitCycle: number; inviteExpirationTime: number } }>;
	count(userId: string, afterId: string): Promise<number>;
	insert(row: InviteRow): Promise<InviteRow>;
	find(id: string): Promise<InviteRow | null>;
	delete(id: string): Promise<void>;
	list(userId: string, pagination: PaginationPlan, limit: number): Promise<InviteRow[]>;
	loadUsers(rows: readonly InviteRow[], viewerId: string, now: number): Promise<ReadonlyMap<string, unknown>>;
	newId(now: number): string;
	createdAtFromId(id: string): number;
	generateCode(now: number): string;
	now(): number;
}
export class InviteError extends Error {
	constructor(readonly code: string, readonly id: string, message: string) {
		super(message);
	}
}
const empty = compileInput<object>({ type: 'object', properties: {}, required: [] });
const deletion = compileInput<{ inviteId: string }>({ type: 'object', properties: { inviteId: { type: 'string', format: 'misskey:id' } }, required: ['inviteId'] });
const listing = compileInput<PaginationInput & { limit: number }>({ type: 'object', properties: {
	limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 }, sinceId: { type: 'string', format: 'misskey:id' }, untilId: { type: 'string', format: 'misskey:id' }, sinceDate: { type: 'integer' }, untilDate: { type: 'integer' },
}, required: [] });
export function renderInvite(row: InviteRow, createdAt: number, users: ReadonlyMap<string, unknown>) {
	return {
		id: row.id, code: row.code, expiresAt: row.expiresAt?.toISOString() ?? null, createdAt: new Date(createdAt).toISOString(),
		createdBy: row.createdById ? users.get(row.createdById) ?? null : null, usedBy: row.usedById ? users.get(row.usedById) ?? null : null,
		usedAt: row.usedAt?.toISOString() ?? null, used: !!row.usedAt,
	};
}
export function createInvites(ports: InvitePorts) {
	return {
		async execute(operation: InviteOperation, access: AccessRequest, raw: unknown, now: number) {
			const actor = requireCredential(access.credential);
			const facts = await ports.readActor(actor.userId, now);
			if (facts.isSuspended) {
				throw new AccessDenied('YOUR_ACCOUNT_SUSPENDED');
			}
			if (!facts.isAdministrator && !facts.policies.canInvite) {
				throw new InviteError('ROLE_PERMISSION_DENIED', '7f86f06f-7e15-4057-8561-f4b6d4ac755a', 'You are not assigned to a required role.');
			}
			access.authorizeFacts(facts);
			if (operation === 'delete') {
				const { inviteId } = deletion(raw);
				const row = await ports.find(inviteId);
				if (!row) {
					throw new InviteError('NO_SUCH_INVITE_CODE', 'cd4f9ae4-7854-4e3e-8df9-c296f051e634', 'No such invite code.');
				}
				if (row.createdById !== actor.userId && !facts.isModerator) {
					throw new InviteError('ACCESS_DENIED', '5eb8d909-2540-4970-90b8-dd6f86088121', 'Access denied.');
				}
				if (row.usedAt && !facts.isModerator) {
					throw new InviteError('CAN_NOT_DELETE_INVITE_CODE', 'ff17af39-000c-4d4e-abdf-848fa30fc1ce', "You can't delete this invite code.");
				}
				await ports.delete(row.id);
				return;
			}
			let rows: InviteRow[];
			if (operation === 'list') {
				const params = listing(raw);
				rows = await ports.list(actor.userId, planPagination(params, ports.newId), params.limit);
			} else {
				empty(raw);
				const policies = facts.policies;
				const count = policies.inviteLimit ? await ports.count(actor.userId, ports.newId(ports.now() - policies.inviteLimitCycle * 60000)) : null;
				if (operation === 'limit') {
					return { remaining: count === null ? null : Math.max(0, policies.inviteLimit - count) };
				}
				if (count !== null && count >= policies.inviteLimit) {
					throw new InviteError('EXCEEDED_LIMIT_OF_CREATE_INVITE_CODE', '8b165dd3-6f37-4557-8db1-73175d63c641', 'You have exceeded the limit for creating an invitation code.');
				}
				// Keep the pinned independent count/insert boundary, including races and unique-code failures.
				const id = ports.newId(ports.now());
				const expiresAt = policies.inviteExpirationTime ? new Date(ports.now() + policies.inviteExpirationTime * 60000) : null;
				const code = ports.generateCode(ports.now());
				rows = [await ports.insert({ id, code, createdById: actor.userId, usedById: null, usedAt: null, expiresAt })];
			}
			// The pinned insertOne refetch has no relations; create consequently packs both users as null.
			const users = operation === 'create' ? new Map<string, unknown>() : await ports.loadUsers(rows, actor.userId, now);
			const result = rows.map(row => renderInvite(row, ports.createdAtFromId(row.id), users));
			return operation === 'create' ? result[0] : result;
		},
	};
}
