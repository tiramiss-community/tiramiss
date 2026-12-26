/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput, requireCredential } from '../access/public.js';
import { planPagination } from '../shared/pagination.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { PaginationInput, PaginationPlan } from '../shared/pagination.js';
import type { AnnouncementRow } from './public.js';

export interface AdminAnnouncementRow extends AnnouncementRow {
	isActive: boolean;
	autoArchiveAt: Date | null;
	forExistingUsers: boolean;
	reads: number;
}
export interface AnnouncementAdminListQuery {
	status: 'all' | 'active' | 'archived';
	userId: string | null;
	now: Date;
	page: PaginationPlan;
	limit: number;
}
const input = compileInput<PaginationInput & { limit: number; status: AnnouncementAdminListQuery['status']; userId?: string | null }>({
	type: 'object', properties: {
		limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
		sinceId: { type: 'string', format: 'misskey:id' }, untilId: { type: 'string', format: 'misskey:id' },
		sinceDate: { type: 'integer' }, untilDate: { type: 'integer' },
		userId: { type: 'string', format: 'misskey:id', nullable: true },
		status: { type: 'string', enum: ['all', 'active', 'archived'], default: 'active' },
	}, required: [],
});

export function createAnnouncementAdminList(ports: {
	readActor(id: string, now: number): Promise<AccessFacts>;
	list(query: AnnouncementAdminListQuery): Promise<AdminAnnouncementRow[]>;
	idFromDate(date: number): string;
	createdAtFromId(id: string): number;
}) {
	return async (access: AccessRequest, raw: unknown, now: number) => {
		const actor = requireCredential(access.credential);
		access.authorizeFacts(await ports.readActor(actor.userId, now));
		const params = input(raw);
		const rows = await ports.list({ status: params.status, userId: params.userId ?? null, now: new Date(now), page: planPagination(params, ports.idFromDate), limit: params.limit });
		return rows.map(row => ({
			id: row.id, createdAt: new Date(ports.createdAtFromId(row.id)).toISOString(), updatedAt: row.updatedAt?.toISOString() ?? null,
			title: row.title, text: row.text, imageUrl: row.imageUrl, icon: row.icon, display: row.display,
			isActive: row.isActive && (row.autoArchiveAt === null || row.autoArchiveAt.getTime() > now),
			autoArchiveAt: row.autoArchiveAt?.toISOString() ?? null, forExistingUsers: row.forExistingUsers,
			silence: row.silence, needConfirmationToRead: row.needConfirmationToRead, userId: row.userId, reads: row.reads,
		}));
	};
}
