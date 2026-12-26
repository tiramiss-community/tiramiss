/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { compileInput, requireCredential } from '../access/public.js';
import { planPagination } from '../shared/pagination.js';
import { renderChannel } from './public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { PaginationInput, PaginationPlan } from '../shared/pagination.js';
import type { ChannelMaterials, ChannelPorts, ChannelRow } from './public.js';

export const channelCatalogOperations = ['search', 'owned', 'my-favorites', 'featured'] as const;
type ChannelCatalogOperation = typeof channelCatalogOperations[number];

export function channelCatalogRequiresCredential(operation: ChannelCatalogOperation): boolean {
	return operation === 'owned' || operation === 'my-favorites';
}

const id = { type: 'string', format: 'misskey:id' };
const page = {
	sinceId: id,
	untilId: id,
	sinceDate: { type: 'integer' },
	untilDate: { type: 'integer' },
	limit: { type: 'integer', minimum: 1, maximum: 100, default: 5 },
};
type PageInput = PaginationInput & { limit: number };
type SearchInput = { query: string; type: 'nameAndDescription' | 'nameOnly' };

const validateSearch = compileInput<PageInput & SearchInput>({
	type: 'object',
	properties: {
		query: { type: 'string' },
		type: { type: 'string', enum: ['nameAndDescription', 'nameOnly'], default: 'nameAndDescription' },
		...page,
	},
	required: ['query'],
});
const validateOwned = compileInput<PageInput>({ type: 'object', properties: page, required: [] });
const validateUnpaged = compileInput<object>({ type: 'object', properties: {}, required: [] });

export interface ChannelCatalogPorts extends Pick<ChannelPorts, 'createdAtFromId'> {
	readActor(id: string): Promise<AccessFacts>;
	idFromDate(date: number): string;
	search(input: SearchInput, page: PaginationPlan, limit: number): Promise<ChannelRow[]>;
	owned(id: string, page: PaginationPlan, limit: number): Promise<ChannelRow[]>;
	favorites(id: string): Promise<(ChannelRow | null)[]>;
	featured(): Promise<ChannelRow[]>;
	loadMany(rows: readonly ChannelRow[], viewerId: string | null): Promise<{ row: ChannelRow; materials: ChannelMaterials }[]>;
}

export function createChannelCatalog(ports: ChannelCatalogPorts) {
	return {
		async execute(operation: ChannelCatalogOperation, access: AccessRequest, raw: unknown) {
			const viewerId = access.credential?.userId ?? null;
			let channels: (ChannelRow | null)[];

			if (channelCatalogRequiresCredential(operation)) {
				const { userId } = requireCredential(access.credential);
				access.authorizeFacts(await ports.readActor(userId));

				if (operation === 'owned') {
					const input = validateOwned(raw);
					channels = await ports.owned(userId, planPagination(input, ports.idFromDate), input.limit);
				} else {
					validateUnpaged(raw);
					channels = await ports.favorites(userId);
				}
			} else if (operation === 'search') {
				const input = validateSearch(raw);
				channels = await ports.search(input, planPagination(input, ports.idFromDate), input.limit);
			} else {
				validateUnpaged(raw);
				channels = await ports.featured();
			}

			const rows = channels.map(row => {
				if (row === null) {
					throw new Error('Favorite channel is missing');
				}
				return row;
			});
			const catalog = await ports.loadMany(rows, viewerId);
			return catalog.map(({ row, materials }) => renderChannel(row, materials, ports.createdAtFromId));
		},
	};
}
