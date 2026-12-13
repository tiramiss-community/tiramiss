/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { compileInput, requireCredential } from '../access/public.js';
import { planPagination } from '../shared/pagination.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { PaginationInput, PaginationPlan } from '../shared/pagination.js';
import type { MiDetailedUser, MiDetailedUserReader } from '../user-detail/public.js';
import type { MuteKind } from './public.js';

export interface UserMuteListRow {
	id: string;
	muteeId: string;
	expiresAt?: Date | null;
}

export interface UserMuteListPorts {
	readActor(userId: string): Promise<AccessFacts>;
	readPage(kind: MuteKind, userId: string, pagination: PaginationPlan, limit: number): Promise<UserMuteListRow[]>;
	readMute(kind: MuteKind, id: string): Promise<UserMuteListRow>;
	users: MiDetailedUserReader;
	createdAtFromId(id: string): number;
	idFromDate(date: number): string;
}

const readInput = compileInput<PaginationInput & { limit: number }>({
	type: 'object',
	properties: {
		limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 },
		sinceId: { type: 'string', format: 'misskey:id' },
		untilId: { type: 'string', format: 'misskey:id' },
		sinceDate: { type: 'integer' },
		untilDate: { type: 'integer' },
	},
	required: [],
});

export function createUserMuteList(ports: UserMuteListPorts) {
	async function pack(kind: MuteKind, source: UserMuteListRow | string, viewerId: string | null, now: number, packedMutee?: MiDetailedUser) {
		const row = typeof source === 'string' ? await ports.readMute(kind, source) : source;
		return {
			id: row.id,
			createdAt: new Date(ports.createdAtFromId(row.id)).toISOString(),
			...(kind === 'mute' ? { expiresAt: row.expiresAt?.toISOString() ?? null } : {}),
			muteeId: row.muteeId,
			mutee: packedMutee ?? await ports.users.readOne(row.muteeId, viewerId, now),
		};
	}

	async function packMany(kind: MuteKind, rows: readonly UserMuteListRow[], viewerId: string, now: number) {
		const users = await ports.users.readMany(rows.map(row => row.muteeId), viewerId, now);
		const byId = new Map(users.map(user => [user.id, user]));
		return Promise.all(rows.map(row => pack(kind, row, viewerId, now, byId.get(row.muteeId))));
	}

	return {
		pack,
		packMany,
		async list(kind: MuteKind, access: AccessRequest, raw: unknown, now: () => number) {
			const actor = requireCredential(access.credential);
			access.authorize(await ports.readActor(actor.userId));
			const { limit, ...cursors } = readInput(raw);
			const rows = await ports.readPage(kind, actor.userId, planPagination(cursors, ports.idFromDate), limit);
			return packMany(kind, rows, actor.userId, now());
		},
	};
}
