/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createApiEndpoints } from '../http/api-endpoint.js';
import { createAdminSendEmail } from '../modules/account-email/admin-send.js';
import { roleAccessFacts } from '../modules/role/public.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { createIdCodec } from '../platform/id-codec.js';
import { compileInput } from '../modules/access/public.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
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
	const ids = createIdCodec(config.id);
	const sendEmail = createAdminSendEmail({
		sendEmail: email.sendEmail,
		async readActor(userId, now) {
			const facts = await readRoleAuthorizationFacts(resources.dataSource.manager, userId, ids.createdAtFromId);
			return roleAccessFacts(userId, facts, now);
		},
	});
	return createApiEndpoints({
		authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger),
		logger: resources.logger,
		endpoints: [{
			name: 'email-address/available',
			access: { requireCredential: false },
			handle: (_access, input) => email.validateEmailForAccount(readEmailInput(input).emailAddress),
		}, {
			name: 'admin/send-email',
			access: { requireCredential: true, requireModerator: true, kind: 'write:admin:send-email' },
			handle: (access, input) => sendEmail(access, input, Date.now()),
		}],
	});
}
