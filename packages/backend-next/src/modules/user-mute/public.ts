/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { AccessDenied, compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
export type MuteKind = 'mute' | 'renote-mute';
export interface UserMuteRow {
	id: string;
	muterId: string;
	muteeId: string;
}
export interface UserMutePorts {
	readActor(id: string): Promise<AccessFacts & { movedToUri: string | null }>;
	userExists(id: string): Promise<boolean>;
	find(kind: MuteKind, muterId: string, muteeId: string): Promise<UserMuteRow | null>;
	insert(kind: MuteKind, row: UserMuteRow & { expiresAt: Date | null }): Promise<void>;
	remove(kind: MuteKind, rows: readonly UserMuteRow[]): Promise<void>;
	refresh(kind: MuteKind, userId: string): Promise<void>;
	limit(kind: MuteKind, userId: string): Promise<void>;
	newId(): string;
}
export class UserMuteError extends Error {
	constructor(
		readonly code: string,
		readonly id: string,
		message: string,
		readonly info?: object,
	) {
		super(message);
	}
}
const errorIds = {
	mute: {
		create: ['6fef56f3-e765-4957-88e5-c6f65329b8a5', 'a4619cb2-5f23-484b-9301-94c903074e10', '7e7359cb-160c-4956-b08f-4d1c653cd007'],
		delete: ['b851d00b-8ab1-4a56-8b1b-e24187cb48ef', 'f428b029-6b39-4d48-a1d2-cc1ae6dd5cf9', '5467d020-daa9-4553-81e1-135c0c35a96d'],
	},
	'renote-mute': {
		create: ['5e0a5dff-1e94-4202-87ae-4d9c89eb2271', '37285718-52f7-4aef-b7de-c38b8e8a8420', 'ccfecbe4-1f1c-4fc2-8a3d-c3ffee61cb7b'],
		delete: ['9b6728cf-638c-4aa1-bedb-e07d8101474d', '619b1314-0850-4597-a242-e245f3da42af', '2e4ef874-8bf0-4b4b-b069-4598f6d05817'],
	},
} as const;
const input = compileInput<{ userId: string; expiresAt?: number | null }>({
	type: 'object',
	properties: {
		userId: { type: 'string', format: 'misskey:id' },
		expiresAt: { type: 'integer', nullable: true },
	},
	required: ['userId'],
});
const targetInput = compileInput<{ userId: string }>({
	type: 'object',
	properties: { userId: { type: 'string', format: 'misskey:id' } },
	required: ['userId'],
});
export function createUserMuting(ports: UserMutePorts) {
	return {
		async execute(kind: MuteKind, operation: 'create' | 'delete', access: AccessRequest, raw: unknown, now: () => number): Promise<void> {
			const actor = requireCredential(access.credential);
			if (operation === 'create') {
				await ports.limit(kind, actor.userId);
			}
			const facts = await ports.readActor(actor.userId);
			if (facts.isSuspended) {
				throw new AccessDenied('YOUR_ACCOUNT_SUSPENDED');
			}
			if (operation === 'create' && facts.movedToUri) {
				throw new UserMuteError('YOUR_ACCOUNT_MOVED', '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31', 'You have moved your account.');
			}
			access.authorizeFacts(facts);
			const params = kind === 'mute' && operation === 'create' ? input(raw) : targetInput(raw);
			const [unknownId, selfId, stateId] = errorIds[kind][operation];
			if (actor.userId === params.userId) {
				throw new UserMuteError('MUTEE_IS_YOURSELF', selfId, 'Mutee is yourself.');
			}
			if (!(await ports.userExists(params.userId))) {
				throw new UserMuteError('NO_SUCH_USER', unknownId, 'No such user.');
			}
			const row = await ports.find(kind, actor.userId, params.userId);
			if (operation === 'create') {
				if (row) {
					throw new UserMuteError('ALREADY_MUTING', stateId, 'You are already muting that user.');
				}
				const expiresAt = kind === 'mute' ? (params as { expiresAt?: number | null }).expiresAt : null;
				if (expiresAt && expiresAt <= now()) {
					return;
				}
				await ports.insert(kind, {
					id: ports.newId(),
					muterId: actor.userId,
					muteeId: params.userId,
					expiresAt: expiresAt ? new Date(expiresAt) : null,
				});
			} else {
				if (!row) {
					throw new UserMuteError('NOT_MUTING', stateId, 'You are not muting that user.');
				}
				await ports.remove(kind, [row]);
			}
			// The fixed upstream awaits renote refresh, while normal mute refresh is detached.
			if (kind === 'renote-mute') {
				await ports.refresh(kind, actor.userId);
			} else {
				void ports.refresh(kind, actor.userId);
			}
		},
	};
}
