/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { AccessDenied, compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';

export interface UserListRow {
	id: string;
	userId: string;
	name: string;
	isPublic: boolean;
}

export type UserListOperation = 'create' | 'update' | 'delete';

export interface UserListPorts {
	readActor(id: string): Promise<AccessFacts & { movedToUri: string | null }>;
	readLimit(id: string, now: number): Promise<number>;
	count(userId: string): Promise<number>;
	find(id: string, userId?: string): Promise<UserListRow | null>;
	insert(row: Omit<UserListRow, 'isPublic'>): Promise<UserListRow>;
	update(id: string, change: Partial<Pick<UserListRow, 'name' | 'isPublic'>>): Promise<void>;
	delete(id: string): Promise<void>;
	memberIds(id: string): Promise<string[]>;
	newId(): string;
	createdAtFromId(id: string): number;
}

export class UserListError extends Error {
	constructor(readonly code: string, readonly id: string, message: string) {
		super(message);
	}
}

const name = { type: 'string', minLength: 1, maxLength: 100 };
const listId = { type: 'string', format: 'misskey:id' };
const createInput = compileInput<{ name: string }>({ type: 'object', properties: { name }, required: ['name'] });
const updateInput = compileInput<{ listId: string; name?: string; isPublic?: boolean }>({ type: 'object', properties: { listId, name, isPublic: { type: 'boolean' } }, required: ['listId'] });
const deleteInput = compileInput<{ listId: string }>({ type: 'object', properties: { listId }, required: ['listId'] });

export function renderUserList(row: UserListRow, userIds: string[], createdAtFromId: UserListPorts['createdAtFromId']) {
	return { id: row.id, createdAt: new Date(createdAtFromId(row.id)).toISOString(), name: row.name, userIds, isPublic: row.isPublic };
}

export function createUserLists(ports: UserListPorts) {
	const pack = async (row: UserListRow) => renderUserList(row, await ports.memberIds(row.id), ports.createdAtFromId);
	return {
		async execute(operation: UserListOperation, access: AccessRequest, input: unknown, now = Date.now()) {
			const actor = requireCredential(access.credential);
			const facts = await ports.readActor(actor.userId);
			if (facts.isSuspended) {
				throw new AccessDenied('YOUR_ACCOUNT_SUSPENDED');
			}
			if (operation === 'create' && facts.movedToUri) {
				throw new UserListError('YOUR_ACCOUNT_MOVED', '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31', 'You have moved your account.');
			}
			access.authorize(facts);
			if (operation === 'create') {
				const ps = createInput(input);
				const count = await ports.count(actor.userId);
				if (count >= await ports.readLimit(actor.userId, now)) {
					throw new UserListError('TOO_MANY_USERLISTS', '0cf21a28-7715-4f39-a20d-777bfdb8d138', 'You cannot create user list any more.');
				}
				return pack(await ports.insert({ id: ports.newId(), userId: actor.userId, name: ps.name }));
			}
			const ps: { listId: string; name?: string; isPublic?: boolean } = operation === 'update' ? updateInput(input) : deleteInput(input);
			const row = await ports.find(ps.listId, actor.userId);
			if (row === null) {
				throw new UserListError('NO_SUCH_LIST', operation === 'update' ? '796666fe-3dff-4d39-becb-8a5932c1d5b7' : '78436795-db79-42f5-b1e2-55ea2cf19166', 'No such list.');
			}
			if (operation === 'delete') {
				await ports.delete(row.id);
				return;
			}
			await ports.update(row.id, { ...(ps.name === undefined ? {} : { name: ps.name }), ...(ps.isPublic === undefined ? {} : { isPublic: ps.isPublic }) });
			const updated = await ports.find(row.id);
			if (updated === null) {
				throw Error('User list disappeared after update');
			}
			return pack(updated);
		},
	};
}
