/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { AccountEmail } from './public.js';

const readInput = compileInput<{ to: string; subject: string; text: string }>({
	type: 'object',
	properties: {
		to: { type: 'string' },
		subject: { type: 'string' },
		text: { type: 'string' },
	},
	required: ['to', 'subject', 'text'],
});

export function createAdminSendEmail(ports: Pick<AccountEmail, 'sendEmail'> & {
	readActor(userId: string, now: number): Promise<AccessFacts>;
}) {
	return async (access: AccessRequest, input: unknown, now: number): Promise<void> => {
		const actor = requireCredential(access.credential);
		access.authorizeFacts(await ports.readActor(actor.userId, now));
		const { to, subject, text } = readInput(input);
		await ports.sendEmail(to, subject, text, text);
	};
}
