/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput, requireCredential } from '../access/public.js';
import { planPagination } from '../shared/pagination.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { PaginationInput, PaginationPlan } from '../shared/pagination.js';
import type { PageRow } from './read.js';

export type PageList = 'i/pages' | 'i/page-likes' | 'users/pages' | 'pages/featured';
export interface PageListPorts {
	readActor(id: string): Promise<AccessFacts>;
	listPages(query: { userId?: string; featured: boolean; publicOnly: boolean; limit: number; pagination: PaginationPlan }): Promise<PageRow[]>;
	listLikes(userId: string, limit: number, pagination: PaginationPlan): Promise<{ id: string; page: PageRow }[]>;
	packMany(pages: readonly PageRow[], viewerId: string | null, now: number): Promise<unknown[]>;
	idFromDate(date: number): string;
}
const properties = {
	limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
	sinceId: { type: 'string', format: 'misskey:id' }, untilId: { type: 'string', format: 'misskey:id' },
	sinceDate: { type: 'integer' }, untilDate: { type: 'integer' },
};
const paging = compileInput<PaginationInput & { limit: number }>({ type: 'object', properties, required: [] });
const userPaging = compileInput<PaginationInput & { limit: number; userId: string }>({ type: 'object', properties: { ...properties, userId: { type: 'string', format: 'misskey:id' } }, required: ['userId'] });
const featuredInput = compileInput<object>({ type: 'object', properties: {}, required: [] });

export function createPageLists(ports: PageListPorts) {
	return {
		async execute(operation: PageList, access: AccessRequest, raw: unknown, now: number) {
			if (operation.startsWith('i/')) {
				access.authorizeFacts(await ports.readActor(requireCredential(access.credential).userId));
			}
			if (operation === 'pages/featured') {
				featuredInput(raw);
				return ports.packMany(await ports.listPages({ featured: true, publicOnly: true, limit: 10, pagination: { order: 'DESC' } }), access.credential?.userId ?? null, now);
			}
			const params: PaginationInput & { limit: number; userId?: string } = operation === 'users/pages' ? userPaging(raw) : paging(raw);
			const pagination = planPagination(params, ports.idFromDate);
			const userId = operation === 'users/pages' ? params.userId! : requireCredential(access.credential).userId;
			if (operation === 'i/page-likes') {
				const likes = await ports.listLikes(userId, params.limit, pagination);
				const pages = await ports.packMany(likes.map(like => like.page), userId, now);
				return likes.map((like, index) => ({ id: like.id, page: pages[index] }));
			}
			// The pinned own/user list endpoints deliberately omit the viewer from Page packing.
			return ports.packMany(await ports.listPages({ userId, featured: false, publicOnly: operation === 'users/pages', limit: params.limit, pagination }), null, now);
		},
	};
}
