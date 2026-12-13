/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { UserPinError } from '../modules/user-pins/public.js';
import type { createUserPins } from '../modules/user-pins/public.js';
import type { ApiEndpoint } from './api-endpoint.js';
import type { ApiErrorBody } from './api-error.js';

const errors = {
	missing: { code: 'NO_SUCH_NOTE', message: 'No such note.' },
	limit: { code: 'PIN_LIMIT_EXCEEDED', id: '72dab508-c64d-498f-8740-a8eec1ba385a', message: 'You can not pin notes any more.' },
	duplicate: { code: 'ALREADY_PINNED', id: '8b18c2b7-68fe-4edb-9892-c0cbaeb6c913', message: 'That note has already been pinned.' },
	moved: { code: 'YOUR_ACCOUNT_MOVED', id: '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31', message: 'You have moved your account.', kind: 'permission' },
} as const;

export function createUserPinEndpoints(changePin: ReturnType<typeof createUserPins>): ApiEndpoint[] {
	return (['pin', 'unpin'] as const).map(operation => ({
		name: `i/${operation}`,
		access: { requireCredential: true, kind: 'write:account' },
		handle: (access, input) => changePin(operation, access, input, Date.now()),
		errors(error): ApiErrorBody | undefined {
			if (!(error instanceof UserPinError)) {
				return undefined;
			}
			if (error.reason === 'missing') {
				return { ...errors.missing, id: operation === 'pin' ? '56734f8b-3928-431e-bf80-6ff87df40cb3' : '454170ce-9d63-4a43-9da1-ea10afe81e21' };
			}
			return errors[error.reason];
		},
	}));
}
