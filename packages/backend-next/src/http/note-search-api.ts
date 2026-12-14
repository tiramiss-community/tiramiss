/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createApiEndpoints } from './api-endpoint.js';
import { compileInput } from '../modules/access/public.js';
import { MiNoteSearchError } from '../modules/search/notes.js';
import type { ApiEndpoint, ApiEndpointsOptions } from './api-endpoint.js';
import type { createNoteSearch, MiFulltextSearchInput, MiTagSearchInput } from '../modules/search/notes.js';

const pagination = {
	sinceId: { type: 'string', format: 'misskey:id' },
	untilId: { type: 'string', format: 'misskey:id' },
	sinceDate: { type: 'integer' },
	untilDate: { type: 'integer' },
	limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
};
const parseFulltext = compileInput<MiFulltextSearchInput>({
	type: 'object',
	properties: {
		query: { type: 'string' },
		rangeStartAt: { type: 'integer', nullable: true },
		rangeEndAt: { type: 'integer', nullable: true },
		...pagination,
		offset: { type: 'integer', default: 0 },
		host: { type: 'string' },
		userId: { type: 'string', format: 'misskey:id', nullable: true, default: null },
		channelId: { type: 'string', format: 'misskey:id', nullable: true, default: null },
	},
	required: ['query'],
});
const parseTags = compileInput<MiTagSearchInput>({
	allOf: [
		{
			anyOf: [
				{ type: 'object', properties: { tag: { type: 'string', minLength: 1 } }, required: ['tag'] },
				{ type: 'object', properties: { query: { type: 'array', minItems: 1, items: {
					type: 'array', minItems: 1, items: { type: 'string', minLength: 1 },
				} } }, required: ['query'] },
			],
		},
		{
			type: 'object',
			properties: {
				reply: { type: 'boolean', nullable: true, default: null },
				renote: { type: 'boolean', nullable: true, default: null },
				withFiles: { type: 'boolean', default: false },
				poll: { type: 'boolean', nullable: true, default: null },
				...pagination,
			},
		},
	],
});

export function createNoteSearchApi(options: Omit<ApiEndpointsOptions, 'endpoints'>, search: ReturnType<typeof createNoteSearch>, enableFulltext: boolean) {
	const endpoints: ApiEndpoint[] = [{
		name: 'notes/search-by-tag',
		access: {},
		handle: (access, input) => search.tags(parseTags(input), access.credential?.userId ?? null, Date.now()),
	}];
	if (enableFulltext) {
		endpoints.push({
			name: 'notes/search',
			access: { requireCredential: false },
			handle: (access, input) => search.fulltext(parseFulltext(input), access.credential?.userId ?? null, Date.now()),
			errors: error => error instanceof MiNoteSearchError ? {
				message: error.message, code: 'UNAVAILABLE', id: '0b44998d-77aa-4427-80d0-d2c9b8523011',
			} : undefined,
		});
	}
	return createApiEndpoints({ ...options, endpoints });
}
