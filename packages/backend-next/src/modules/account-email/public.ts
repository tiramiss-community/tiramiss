/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export type EmailAvailability =
	| { available: true; reason: null }
	| { available: false; reason: 'used' | 'format' | 'disposable' | 'mx' | 'smtp' | 'banned' | 'network' | 'blacklist' | null };

export interface EmailValidationSettings {
	enableActiveEmailValidation: boolean;
	enableVerifymailApi: boolean;
	verifymailAuthKey: string | null;
	enableTruemailApi: boolean;
	truemailInstance: string | null;
	truemailAuthKey: string | null;
	bannedEmailDomains: readonly string[];
}

export interface EmailDeliverySettings {
	enableEmail: boolean;
	email: string | null;
	name: string | null;
	logoImageUrl: string | null;
	iconUrl: string | null;
	smtpHost: string | null;
	smtpPort: number | null;
	smtpSecure: boolean;
	smtpUser: string | null;
	smtpPass: string | null;
}

export interface AccountEmail {
	validateEmailForAccount(emailAddress: string): Promise<EmailAvailability>;
	sendEmail(to: string, subject: string, html: string, text: string): Promise<void>;
}

export interface ValidationResult {
	valid: boolean;
	reason?: string | null;
}

interface AccountEmailPorts {
	hasVerifiedEmail(emailAddress: string): Promise<boolean>;
	readValidationSettings(): Promise<EmailValidationSettings>;
	readDeliverySettings(): Promise<EmailDeliverySettings>;
	verifyMail(emailAddress: string, key: string): Promise<ValidationResult>;
	trueMail(instance: string, emailAddress: string, key: string): Promise<ValidationResult>;
	deepValidate(emailAddress: string): Promise<ValidationResult>;
	deliver(settings: EmailDeliverySettings, to: string, subject: string, html: string, text: string): Promise<void>;
}

const emailFormat = /^[a-zA-Z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

// 本家の変換表は外部サービスが返す 'format' を含まず、その場合は公開理由が null になる。
const validationReasons = new Map<string, EmailAvailability['reason']>([
	['regex', 'format'],
	['disposable', 'disposable'],
	['mx', 'mx'],
	['smtp', 'smtp'],
	['network', 'network'],
	['blacklist', 'blacklist'],
]);

export function createAccountEmailService(ports: AccountEmailPorts): AccountEmail {
	async function validateAddress(emailAddress: string, settings: EmailValidationSettings): Promise<ValidationResult> {
		if (!settings.enableActiveEmailValidation) {
			return { valid: true };
		}
		if (settings.enableVerifymailApi && settings.verifymailAuthKey !== null) {
			return await ports.verifyMail(emailAddress, settings.verifymailAuthKey);
		}
		if (settings.enableTruemailApi && settings.truemailInstance && settings.truemailAuthKey !== null) {
			return await ports.trueMail(settings.truemailInstance, emailAddress, settings.truemailAuthKey);
		}
		return await ports.deepValidate(emailAddress);
	}

	return {
		async validateEmailForAccount(emailAddress) {
			if (!emailFormat.test(emailAddress)) {
				return { available: false, reason: 'format' };
			}
			if (await ports.hasVerifiedEmail(emailAddress)) {
				return { available: false, reason: 'used' };
			}

			const settings = await ports.readValidationSettings();
			const validation = await validateAddress(emailAddress, settings);
			if (!validation.valid) {
				return { available: false, reason: validationReasons.get(validation.reason ?? '') ?? null };
			}

			const domain = emailAddress.split('@')[1].toLowerCase();
			if (settings.bannedEmailDomains.some(banned => `.${domain}`.endsWith(`.${banned}`))) {
				return { available: false, reason: 'banned' };
			}

			return { available: true, reason: null };
		},

		async sendEmail(to, subject, html, text) {
			const settings = await ports.readDeliverySettings();
			if (settings.enableEmail) {
				await ports.deliver(settings, to, subject, html, text);
			}
		},
	};
}
