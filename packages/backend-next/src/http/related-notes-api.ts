/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createApiEndpoints } from './api-endpoint.js';
import { compileInput } from '../modules/access/public.js';
import { RelatedNoteNotFound } from '../modules/note/public.js';
import type { ApiEndpointsOptions } from './api-endpoint.js';
import type { createRelatedNotes, RelatedNotesInput } from '../modules/note/public.js';

const schemas = {
	common: {
		noteId: { type: 'string', format: 'misskey:id' },
		limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
	},
	cursor: {
		sinceId: { type: 'string', format: 'misskey:id' },
		untilId: { type: 'string', format: 'misskey:id' },
		sinceDate: { type: 'integer' },
		untilDate: { type: 'integer' },
	},
};
const cursorInput = compileInput<RelatedNotesInput>({ type: 'object', properties: { ...schemas.common, ...schemas.cursor }, required: ['noteId'] });
const conversationInput = compileInput<RelatedNotesInput>({ type: 'object', properties: {
	...schemas.common, offset: { type: 'integer', default: 0 },
}, required: ['noteId'] });

const missingIds = {
	conversation: 'e1035875-9551-45ec-afa8-1ded1fcb53c8',
	renotes: '12908022-2e21-46cd-ba6a-3edaf6093f46',
};

export function createRelatedNotesApi(options: Omit<ApiEndpointsOptions, 'endpoints'>, related: ReturnType<typeof createRelatedNotes>) {
	return createApiEndpoints({ ...options, endpoints: (['children', 'conversation', 'replies', 'renotes'] as const).map(kind => ({
		name: `notes/${kind}`,
		access: {},
		handle: (access, request) => related(
			kind, (kind === 'conversation' ? conversationInput : cursorInput)(request), access.credential?.userId ?? null, Date.now(),
		),
		errors: error => error instanceof RelatedNoteNotFound && (kind === 'conversation' || kind === 'renotes')
			? { message: 'No such note.', code: 'NO_SUCH_NOTE', id: missingIds[kind] } : undefined,
	})) });
}
