/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createApiEndpoints } from './api-endpoint.js';
import { compileInput } from '../modules/access/public.js';
import { PublicTimelineError } from '../modules/note/public.js';
import type { ApiEndpointsOptions } from './api-endpoint.js';
import type { createPublicTimelines, PublicTimelineInput } from '../modules/note/public.js';

const shared = {
	withFiles: { type: 'boolean', default: false },
	withRenotes: { type: 'boolean', default: true },
	limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
	sinceId: { type: 'string', format: 'misskey:id' },
	untilId: { type: 'string', format: 'misskey:id' },
	sinceDate: { type: 'integer' },
	untilDate: { type: 'integer' },
};
const input = {
	local: compileInput<PublicTimelineInput>({ type: 'object', properties: {
		...shared, withReplies: { type: 'boolean', default: false }, allowPartial: { type: 'boolean', default: false },
	} }),
	global: compileInput<PublicTimelineInput>({ type: 'object', properties: shared }),
};
const errors = {
	LTL_DISABLED: { code: 'LTL_DISABLED', message: 'Local timeline has been disabled.', id: '45a6eb02-7695-4393-b023-dd3be9aaaefd' },
	GTL_DISABLED: { code: 'GTL_DISABLED', message: 'Global timeline has been disabled.', id: '0332fc13-6ab2-4427-ae80-a9fadffd1a6b' },
	BOTH_WITH_REPLIES_AND_WITH_FILES: { code: 'BOTH_WITH_REPLIES_AND_WITH_FILES', message: 'Specifying both withReplies and withFiles is not supported', id: 'dd9c8400-1cb5-4eef-8a31-200c5f933793' },
};

export function createPublicTimelinesApi(options: Omit<ApiEndpointsOptions, 'endpoints'>, timeline: ReturnType<typeof createPublicTimelines>) {
	return createApiEndpoints({ ...options, endpoints: (['local', 'global'] as const).map(kind => ({
		name: `notes/${kind}-timeline`,
		access: {},
		handle: (access, request) => timeline(kind, input[kind](request), access.credential?.userId ?? null, Date.now()),
		errors: error => error instanceof PublicTimelineError ? errors[error.code] : undefined,
	})) });
}
