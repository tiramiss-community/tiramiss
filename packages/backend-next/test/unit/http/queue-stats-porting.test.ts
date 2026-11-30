/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createApiEndpoints } from '../../../src/http/api-endpoint.js';
import { createQueueEndpoints } from '../../../src/http/queue-api.js';
import { createQueueAdmin } from '../../../src/modules/queue/public.js';
import type { QueueAdministration } from '../../../src/modules/queue/public.js';

// Replay the externally visible contract changed by upstream a6959a53a976225b292296935cd5de6fd170b271.
// Queue storage and actor lookup are doubles; endpoint registration, HTTP gate and UseCase are real.
test.each([
	{ token: 'queue', moderator: true, suspended: false, status: 200, code: undefined },
	{ token: 'emoji', moderator: true, suspended: false, status: 403, code: 'PERMISSION_DENIED' },
	{ token: 'write', moderator: true, suspended: false, status: 403, code: 'PERMISSION_DENIED' },
	{ token: 'queue', moderator: false, suspended: false, status: 403, code: 'ROLE_PERMISSION_DENIED' },
	{ token: 'queue', moderator: true, suspended: true, status: 403, code: 'YOUR_ACCOUNT_SUSPENDED' },
	{ token: 'native', moderator: true, suspended: false, status: 200, code: undefined },
	{ token: null, moderator: true, suspended: false, status: 401, code: 'CREDENTIAL_REQUIRED' },
])('queue stats scope contract: $token / moderator=$moderator / suspended=$suspended', async ({ token, moderator, suspended, status, code }) => {
	const counts = vi.fn(async () => ({ waiting: 2 }));
	const audit = vi.fn();
	const admin = createQueueAdmin({
		queues: { counts } as unknown as QueueAdministration,
		readActor: async () => ({ isModerator: moderator, isAdministrator: false, isSuspended: suspended }),
		appendAudit: audit,
		onError: error => {
			throw error;
		},
	});
	const scope = { queue: 'read:admin:queue', emoji: 'read:admin:emoji', write: 'write:admin:queue' };
	const app = createApiEndpoints({
		endpoints: createQueueEndpoints(admin),
		authenticate: async value => value === null || value === undefined ? null : ({ credential: value === 'native'
			? { userId: 'actor', native: true }
			: { userId: 'actor', native: false, permissions: new Set([scope[value as keyof typeof scope]]) } }),
		logger: { info: vi.fn(), error: vi.fn() },
	});
	const response = await app.request('/api/admin/queue/stats', { method: 'POST', body: JSON.stringify({ i: token }) });
	expect(response.status).toBe(status);
	if (code) {
		expect(await response.json()).toMatchObject({ error: { code } });
		expect(counts).not.toHaveBeenCalled();
	} else {
		expect(await response.json()).toEqual({ deliver: { waiting: 2 }, inbox: { waiting: 2 }, db: { waiting: 2 }, objectStorage: { waiting: 2 } });
		expect(counts.mock.calls).toHaveLength(4);
	}
	expect(audit).not.toHaveBeenCalled();
});
