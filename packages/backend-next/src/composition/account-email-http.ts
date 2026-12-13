/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createApiEndpoints } from '../http/api-endpoint.js';
import { INTERNAL_ERROR } from '../http/api-error.js';
import { compileInput } from '../modules/access/public.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { VerifyMailRequestFailed } from '../platform/email/validate.js';
import { createAccountEmail } from './account-email.js';
import type { RuntimeConfig } from '../config/types.js';
import type { RuntimeResources } from './create-runtime.js';

const readEmailInput = compileInput<{ emailAddress: string }>({
	type: 'object',
	properties: { emailAddress: { type: 'string' } },
	required: ['emailAddress'],
});

export function createAccountEmailHttp(resources: RuntimeResources, config: RuntimeConfig) {
	const email = createAccountEmail(resources, config);
	return createApiEndpoints({
		authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger),
		logger: resources.logger,
		endpoints: [{
			name: 'email-address/available',
			access: { requireCredential: false },
			handle: (_access, input) => email.validateEmailForAccount(readEmailInput(input).emailAddress),
			errors: error => {
				if (error instanceof VerifyMailRequestFailed) {
					resources.logger.error('email.validation-failed');
					return INTERNAL_ERROR;
				}
				return undefined;
			},
		}],
	});
}
