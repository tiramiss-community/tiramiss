/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createApiEndpoints } from '../../../src/http/api-endpoint.js';
import { createLogger } from '../../../src/platform/logger.js';
for (const credential of [null, { userId: 'alice', native: false as const, permissions: new Set(['read:account', 'write:account']) }]) {
	test(`secure rejects ${credential ? 'application' : 'guest'} before malformed input`, async () => {
		const app = createApiEndpoints({
			authenticate: async () => credential ? { credential } : null, logger: createLogger('test', () => { }), endpoints: [{
				name: 'secure', access: { requireCredential: true, secure: true }, handle: async () => {
					throw Error('must not execute');
				}
			}]
		});
		const response = await app.request('/api/secure', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
		expect(response.status).toBe(400);
		expect((await response.json()).error).toMatchObject({ code: 'ACCESS_DENIED', id: '56f35758-7dd5-468b-8439-5d6fb8ec9b8e' });
	});
}
