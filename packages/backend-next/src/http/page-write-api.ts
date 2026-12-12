/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { PageWriteError } from '../modules/page/public.js';
import type { createPageWriter, PageRateLimitedOperation, PageWriteErrorReason } from '../modules/page/public.js';
import type { ApiEndpoint } from './api-endpoint.js';
import type { ApiErrorBody } from './api-error.js';

const errors: Record<PageWriteErrorReason, ApiErrorBody> = {
	missing: { code: 'NO_SUCH_PAGE', id: '21149b9e-3616-4778-9592-c4ce89f5a864', message: 'No such page.' },
	denied: { code: 'ACCESS_DENIED', id: '3c15cd52-3b4b-4274-967d-6456fc4f792b', message: 'Access denied.' },
	file: { code: 'NO_SUCH_FILE', id: 'cfc23c7c-3887-490e-af30-0ed576703c82', message: 'No such file.' },
	duplicate: { code: 'NAME_ALREADY_EXISTS', id: '2298a392-d4a1-44c5-9ebb-ac1aeaa5a9ab', message: 'Specified name already exists.' },
	moved: { code: 'YOUR_ACCOUNT_MOVED', id: '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31', message: 'You have moved your account.', kind: 'permission' },
	rateLimit: { code: 'RATE_LIMIT_EXCEEDED', id: 'd5826d14-3982-4d2e-8011-b9e9f02499ef', message: 'Rate limit exceeded. Please try again later.', status: 429 },
};
const errorIds = {
	create: { file: 'b7b97489-0f66-4b12-a5ff-b21bd63f6e1c', duplicate: '4650348e-301c-499a-83c9-6aa988c66bc1' },
	update: {},
	delete: { missing: 'eb0c6e1d-d519-4764-9486-52a7e1c6392a', denied: '8b741b3e-2c22-44b3-a15f-29949aa1601e' },
} satisfies Record<string, Partial<Record<PageWriteErrorReason, string>>>;

export function createPageWriteEndpoints(
	writer: ReturnType<typeof createPageWriter>,
	limitGuest: (operation: PageRateLimitedOperation, ip: string | undefined) => Promise<void>,
): ApiEndpoint[] {
	return (['create', 'update', 'delete'] as const).map(operation => {
		const ids: Partial<Record<PageWriteErrorReason, string>> = errorIds[operation];
		return {
			name: `pages/${operation}`,
			access: { requireCredential: true, kind: 'write:pages' },
			limitGuest: operation === 'delete' ? undefined : ip => limitGuest(operation, ip),
			handle: (access, input) => writer[operation](access, input, Date.now()),
			errors: error => error instanceof PageWriteError ? {
				...errors[error.reason], id: ids[error.reason] ?? errors[error.reason].id, info: error.info,
			} : undefined,
		};
	});
}
