/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createApiEndpoints } from './api-endpoint.js';
import { compileInput } from '../modules/access/public.js';
import { MiListRoleTimelineError } from '../modules/note/list-role-timelines.js';
import type { ApiEndpointsOptions } from './api-endpoint.js';
import type { createListRoleTimelines, MiListTimelineInput, MiRoleTimelineInput } from '../modules/note/list-role-timelines.js';

const id = { type: 'string', format: 'misskey:id' };
const pagination = {
	limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
	sinceId: id,
	untilId: id,
	sinceDate: { type: 'integer' },
	untilDate: { type: 'integer' },
};
const listInput = compileInput<MiListTimelineInput>({
	type: 'object',
	properties: {
		...pagination,
		listId: id,
		allowPartial: { type: 'boolean', default: false },
		includeMyRenotes: { type: 'boolean', default: true },
		includeRenotedMyNotes: { type: 'boolean', default: true },
		includeLocalRenotes: { type: 'boolean', default: true },
		withRenotes: { type: 'boolean', default: true },
		withFiles: { type: 'boolean', default: false },
	},
	required: ['listId'],
});
const roleInput = compileInput<MiRoleTimelineInput>({
	type: 'object',
	properties: { ...pagination, roleId: id },
	required: ['roleId'],
});
const errors = {
	NO_SUCH_LIST: { code: 'NO_SUCH_LIST', message: 'No such list.', id: '8fb1fbd5-e476-4c37-9fb0-43d55b63a2ff' },
	NO_SUCH_ROLE: { code: 'NO_SUCH_ROLE', message: 'No such role.', id: 'eb70323a-df61-4dd4-ad90-89c83c7cf26e' },
};

export function createListRoleTimelinesApi(options: Omit<ApiEndpointsOptions, 'endpoints'>, timelines: ReturnType<typeof createListRoleTimelines>) {
	const access = { requireCredential: true, kind: 'read:account' };
	const toApiError = (error: unknown) => error instanceof MiListRoleTimelineError ? errors[error.code] : undefined;
	return createApiEndpoints({ ...options, endpoints: [
		{
			name: 'notes/user-list-timeline', access,
			handle: (request, body) => timelines.list(request, () => listInput(body), Date.now()),
			errors: toApiError,
		},
		{
			name: 'roles/notes', access,
			handle: (request, body) => timelines.role(request, () => roleInput(body), Date.now()),
			errors: toApiError,
		},
	] });
}
