/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createApiEndpoints } from './api-endpoint.js';
import { compileInput } from '../modules/access/public.js';
import type { ApiEndpointsOptions } from './api-endpoint.js';
import type { createFeaturedNotes, MiFeaturedNotesInput } from '../modules/note/public.js';

const input = compileInput<MiFeaturedNotesInput>({
	type: 'object',
	properties: {
		limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
		untilId: { type: 'string', format: 'misskey:id' },
		channelId: { type: 'string', nullable: true, format: 'misskey:id' },
	},
});

export function createFeaturedNotesApi(options: Omit<ApiEndpointsOptions, 'endpoints'>, featuredNotes: ReturnType<typeof createFeaturedNotes>) {
	return createApiEndpoints({ ...options, endpoints: [{
		name: 'notes/featured',
		access: {},
		allowGet: true,
		cacheSec: 3600,
		getQueryTypes: { limit: 'integer' },
		handle: (access, request) => featuredNotes(input(request), access.credential?.userId ?? null),
	}] });
}
