/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { OutboundSend } from '../../application/outbound-http.js';
import type { ValidationResult } from '../../modules/account-email/public.js';

export class VerifyMailRequestFailed extends Error {
	constructor() {
		super('VerifyMail request failed');
	}
}

export function createEmailValidators(send: OutboundSend) {
	return {
		async verifyMail(emailAddress: string, key: string): Promise<ValidationResult> {
			let json: Partial<{
				email_address: string;
				deliverable_email: boolean;
				disposable: boolean;
				mx: boolean;
			}>;
			try {
				const response = await send(`https://verifymail.io/api/${emailAddress}?key=${key}`, {
					method: 'GET',
					headers: {
						'Content-Type': 'application/x-www-form-urlencoded',
						Accept: 'application/json, */*',
					},
				});
				json = await response.json() as typeof json;
				if (Object.keys(json).length === 1 && Reflect.has(json, 'message')) {
					return { valid: false, reason: null };
				}
			} catch {
				throw new VerifyMailRequestFailed();
			}
			if (json.email_address === undefined) {
				return { valid: false, reason: 'format' };
			}
			if (json.deliverable_email !== undefined && !json.deliverable_email) {
				return { valid: false, reason: 'smtp' };
			}
			if (json.disposable) {
				return { valid: false, reason: 'disposable' };
			}
			if (json.mx !== undefined && !json.mx) {
				return { valid: false, reason: 'mx' };
			}
			return { valid: true };
		},

		async trueMail(instance: string, emailAddress: string, key: string): Promise<ValidationResult> {
			try {
				const response = await send(`${instance}?email=${emailAddress}`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: key },
					allowLocalAddress: true,
				});
				const json = await response.json() as {
					email?: string;
					success?: boolean;
					errors?: { list_match?: string; regex?: string; smtp?: string; mx?: string } | null;
				};

				if (json.email === undefined || json.errors?.regex) {
					return { valid: false, reason: 'format' };
				}
				if (json.errors?.smtp) {
					return { valid: false, reason: 'smtp' };
				}
				if (json.errors?.mx) {
					return { valid: false, reason: 'mx' };
				}
				if (!json.success) {
					return { valid: false, reason: json.errors?.list_match || 'blacklist' };
				}
				return { valid: true };
			} catch {
				return { valid: false, reason: 'network' };
			}
		},

		async deepValidate(emailAddress: string): Promise<ValidationResult> {
			const { validate } = await import('deep-email-validator');
			return await validate({
				email: emailAddress,
				validateRegex: true,
				validateMx: true,
				validateTypo: false,
				validateDisposable: true,
				validateSMTP: false,
			});
		},
	};
}
