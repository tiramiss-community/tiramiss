/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { compileInput, requireCredential } from '../access/public.js';
import { planPagination } from '../shared/pagination.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { PaginationInput, PaginationPlan } from '../shared/pagination.js';
import type { MiDetailedUserReader } from '../user-detail/public.js';

export interface ModerationLogRow {
	id: string;
	userId: string;
	type: string;
	info: Record<string, unknown>;
}

export interface ModerationLogInput extends PaginationInput {
	limit: number;
	type?: string | null;
	userId?: string | null;
	search?: string | null;
}

const readInput = compileInput<ModerationLogInput>({
	type: 'object',
	properties: {
		limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
		sinceId: { type: 'string', format: 'misskey:id' },
		untilId: { type: 'string', format: 'misskey:id' },
		sinceDate: { type: 'integer' },
		untilDate: { type: 'integer' },
		type: { type: 'string', nullable: true },
		userId: { type: 'string', format: 'misskey:id', nullable: true },
		search: { type: 'string', nullable: true },
	},
	required: [],
});

interface ModerationLogReaderPorts {
	list(input: ModerationLogInput, page: PaginationPlan): Promise<ModerationLogRow[]>;
	find(id: string): Promise<ModerationLogRow>;
	users: MiDetailedUserReader;
	authorizationFacts(id: string, now: number): Promise<AccessFacts>;
	createdAtFromId(id: string): number;
	idFromDate(date: number): string;
}

export function createModerationLogReader(ports: ModerationLogReaderPorts) {
	async function pack(source: ModerationLogRow | string, now: number, packedUser?: Awaited<ReturnType<MiDetailedUserReader['readOne']>>) {
		const { id, type, info, userId } = typeof source === 'string' ? await ports.find(source) : source;
		const createdAt = new Date(ports.createdAtFromId(id)).toISOString();
		const user = packedUser ?? await ports.users.readOne(userId, null, now);
		return { id, createdAt, type, info, userId, user };
	}

	async function packMany(rows: readonly ModerationLogRow[], now: number) {
		const users = await ports.users.readMany(rows.map(row => row.userId), null, now);
		const byId = new Map(users.map(user => [user.id, user]));
		return Promise.all(rows.map(row => pack(row, now, byId.get(row.userId))));
	}

	return {
		pack,
		packMany,
		async list(access: AccessRequest, raw: unknown, now: number) {
			const actor = requireCredential(access.credential);
			access.authorizeFacts(await ports.authorizationFacts(actor.userId, now));
			const input = readInput(raw);
			const rows = await ports.list(input, planPagination(input, ports.idFromDate));
			return packMany(rows, now);
		},
	};
}
