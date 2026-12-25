/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import type { EventEmitter } from 'node:events';
import type { Logger } from '../application/logger.js';

const sensitiveParts = [
	'password', 'passwd', 'passphrase', 'token', 'secret', 'authorization', 'cookie', 'apikey',
	'privatekey', 'credential', 'captcha', 'hcaptcharesponse', 'grecaptcharesponse',
	'turnstileresponse', 'mcaptcharesponse', 'testcaptcharesponse',
];

function redactProcessField(key: string): boolean {
	const normalized = key.toLowerCase().replace(/[-_.\s]/g, '');
	return normalized === 'i' || sensitiveParts.some(part => normalized.includes(part));
}

export function installProcessErrorHandlers(
	logger: Logger,
	events: Pick<EventEmitter, 'on' | 'off'> = process,
	environment: NodeJS.ProcessEnv = process.env,
): () => void {
	const quiet = Boolean(environment.MK_QUIET) || environment.NODE_ENV === 'test';
	const report = (event: string, error: unknown) => {
		try {
			logger.error(event, { error }, redactProcessField);
		} catch {
			// A failed diagnostic must not throw again from the process exception handler.
		}
	};
	const onRejection = (reason: unknown) => report('process.unhandled_rejection', reason);
	const onException = (error: unknown) => report('process.uncaught_exception', error);

	// Fixed upstream logs and continues; introducing a fatal shutdown policy requires a separate decision.
	if (!quiet) {
		events.on('unhandledRejection', onRejection);
	}
	events.on('uncaughtException', onException);

	return () => {
		events.off('unhandledRejection', onRejection);
		events.off('uncaughtException', onException);
	};
}
