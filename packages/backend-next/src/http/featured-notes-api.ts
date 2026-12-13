/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createApiEndpoints } from './api-endpoint.js';
import { compileInput } from '../modules/access/public.js';
import type { ApiEndpointsOptions } from './api-endpoint.js';
import type { createFeaturedNotes, createUserFeaturedNotes, MiFeaturedNotesInput, MiUserFeaturedNotesInput } from '../modules/note/featured-notes.js';

const limit = { type: 'integer', minimum: 1, maximum: 100, default: 10 };
const id = { type: 'string', format: 'misskey:id' };
const input = compileInput<MiFeaturedNotesInput>({
	type: 'object',
	properties: {
		limit, untilId: id, channelId: { ...id, nullable: true },
	},
});

const userInput = compileInput<MiUserFeaturedNotesInput>({
	type: 'object',
	properties: { limit, untilId: id, userId: id },
	required: ['userId'],
});

export function createFeaturedNotesApi(options: Omit<ApiEndpointsOptions, 'endpoints'>, featuredNotes: ReturnType<typeof createFeaturedNotes>,
	userFeaturedNotes: ReturnType<typeof createUserFeaturedNotes>) {
	return createApiEndpoints({ ...options, endpoints: [{
		name: 'notes/featured',
		access: {},
		allowGet: true,
		cacheSec: 3600,
		getQueryTypes: { limit: 'integer' },
		handle: (access, request) => featuredNotes(input(request), access.credential?.userId ?? null),
	}, {
		name: 'users/featured-notes',
		access: {},
		allowGet: true,
		cacheSec: 3600,
		getQueryTypes: { limit: 'integer' },
		handle: (access, request) => userFeaturedNotes(userInput(request), access.credential?.userId ?? null),
	}] });
}
