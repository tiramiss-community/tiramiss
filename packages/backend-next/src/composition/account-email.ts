/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiUserProfile } from 'backend-upstream/entities';
import { createAccountEmailService } from '../modules/account-email/public.js';
import { createEmailValidators } from '../platform/email/validate.js';
import { createSmtpDelivery } from '../platform/email/deliver.js';
import type { AccountEmail } from '../modules/account-email/public.js';
import type { RuntimeConfig } from '../config/types.js';
import type { RuntimeResources } from './create-runtime.js';

export function createAccountEmail(
	resources: Pick<RuntimeResources, 'dataSource' | 'logger' | 'meta' | 'outboundHttp'>,
	config: Pick<RuntimeConfig, 'url' | 'proxySmtp'>,
): AccountEmail {
	return createAccountEmailService({
		hasVerifiedEmail: email => resources.dataSource.manager.getRepository(MiUserProfile).existsBy({ email, emailVerified: true }),
		readValidationSettings: () => resources.meta.fetch(),
		readDeliverySettings: () => resources.meta.fetch(),
		...createEmailValidators((...args) => resources.outboundHttp.send(...args)),
		deliver: createSmtpDelivery(config, resources.logger),
	});
}
