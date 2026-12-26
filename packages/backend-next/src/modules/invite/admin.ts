/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput, requireCredential } from '../access/public.js';
import { InviteError, renderInvite } from './public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { ModerationLogEntry } from '../audit/public.js';
import type { InvitePorts, InviteRow } from './public.js';

export interface AdminInviteListInput {
	limit: number;
	offset: number;
	type: 'unused' | 'used' | 'expired' | 'all';
	sort?: '+createdAt' | '-createdAt' | '+usedAt' | '-usedAt';
}
export interface AdminInvitePorts extends Pick<InvitePorts, 'insert' | 'loadUsers' | 'newId' | 'createdAtFromId' | 'generateCode' | 'now'> {
	readActor(id: string, now: number): Promise<AccessFacts>;
	listAdmin(input: AdminInviteListInput, now: number): Promise<InviteRow[]>;
	audit(entry: ModerationLogEntry): void;
}
const creation = compileInput<{ count: number; expiresAt?: string | null }>({ type: 'object', properties: {
	count: { type: 'integer', minimum: 1, maximum: 100, default: 1 }, expiresAt: { type: 'string', nullable: true },
}, required: [] });
const listing = compileInput<AdminInviteListInput>({ type: 'object', properties: {
	limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 }, offset: { type: 'integer', default: 0 },
	type: { type: 'string', enum: ['unused', 'used', 'expired', 'all'], default: 'all' },
	sort: { type: 'string', enum: ['+createdAt', '-createdAt', '+usedAt', '-usedAt'] },
}, required: [] });

export function createAdminInvites(ports: AdminInvitePorts) {
	return {
		async execute(operation: 'create' | 'list', access: AccessRequest, raw: unknown, now: number) {
			const actor = requireCredential(access.credential);
			access.authorizeFacts(await ports.readActor(actor.userId, now));
			let rows: InviteRow[];
			if (operation === 'create') {
				const params = creation(raw);
				if (params.expiresAt && Number.isNaN(Date.parse(params.expiresAt))) {
					throw new InviteError('INVALID_DATE_TIME', 'f1380b15-3760-4c6c-a1db-5c3aaf1cbd49', 'Invalid date-time format');
				}
				// Independent inserts preserve partial success when another ticket fails.
				const pending: Promise<InviteRow>[] = [];
				for (let i = 0; i < params.count; i++) {
					pending.push(ports.insert({ id: ports.newId(ports.now()), code: ports.generateCode(ports.now()),
						createdById: actor.userId, usedById: null, usedAt: null, expiresAt: params.expiresAt ? new Date(params.expiresAt) : null }));
				}
				rows = await Promise.all(pending);
				ports.audit({ actorId: actor.userId, type: 'createInvitation', occurredAtMs: ports.now(), info: { invitations: rows } });
			} else {
				rows = await ports.listAdmin(listing(raw), ports.now());
			}
			const loadedUsers = await ports.loadUsers(rows, actor.userId, now);
			// packMany loads users before pack discards hints for unjoined creation rows.
			const users = operation === 'create' ? new Map<string, unknown>() : loadedUsers;
			return rows.map(row => renderInvite(row, ports.createdAtFromId(row.id), users));
		},
	};
}
