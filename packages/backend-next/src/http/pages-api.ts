/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { PageMissing, PageInteractionError } from '../modules/page/public.js';
import type { createPageReader, createPageInteractions, createPageLists, PageList } from '../modules/page/public.js';
import type { ApiEndpoint } from './api-endpoint.js';
export function createPageEndpoints(reader: ReturnType<typeof createPageReader>, interactions: ReturnType<typeof createPageInteractions>, lists: ReturnType<typeof createPageLists>): ApiEndpoint[] {
	return [{
		name: 'pages/show', access: { requireCredential: false },
		handle: (access, input) => reader.show(access, input, Date.now()),
		errors: error => error instanceof PageMissing ? { code: error.code, id: error.id, message: error.message } : undefined,
	}, ...(['like', 'unlike'] as const).map(operation => ({
		name: `pages/${operation}`, access: { requireCredential: true, kind: 'write:page-likes' },
		handle: (access, input) => interactions.execute(operation, access, input),
		errors: error => error instanceof PageInteractionError ? { code: error.code, id: error.id, message: error.message, kind: error.code === 'YOUR_ACCOUNT_MOVED' ? 'permission' : 'client' } : undefined,
	} satisfies ApiEndpoint)), ...(['i/pages', 'i/page-likes', 'users/pages', 'pages/featured'] satisfies PageList[]).map(operation => ({
		name: operation, access: { requireCredential: operation.startsWith('i/'), ...(operation === 'i/pages' ? { kind: 'read:pages' } : operation === 'i/page-likes' ? { kind: 'read:page-likes' } : {}) },
		handle: (access, input) => lists.execute(operation, access, input, Date.now()),
	} satisfies ApiEndpoint))];
}
