/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createAdminInvites } from '../../../src/modules/invite/admin.js';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import type { AdminInvitePorts } from '../../../src/modules/invite/admin.js';
const now = 1800000000000;

function fixture() {
	let id = 0;
	const ports: AdminInvitePorts = {
		readActor: vi.fn(async () => ({ isSuspended: false, isModerator: true, isAdministrator: false })),
		insert: vi.fn(async row => ({ ...row, pendingUserId: null })), loadUsers: vi.fn(async () => new Map()),
		listAdmin: vi.fn(async () => []), newId: () => `ticket${++id}`, createdAtFromId: () => now,
		generateCode: () => 'CODE', now: () => now, audit: vi.fn(),
	};
	return { ports, app: createAdminInvites(ports), access: () => createAccessRequest({ requireCredential: true, requireModerator: true, kind: 'write:admin:invite-codes' }, { userId: 'mod', native: true }) };
}

test('creates requested count without role canInvite limits, logs full saved rows and returns null relations', async () => {
	const f = fixture();
	const response = await f.app.execute('create', f.access(), { count: 2, expiresAt: '2000-01-01' }, now);
	expect(response).toHaveLength(2);
	expect(response[0]).toMatchObject({ createdBy: null, usedBy: null, used: false, expiresAt: '2000-01-01T00:00:00.000Z' });
	expect(f.ports.audit).toHaveBeenCalledWith({ actorId: 'mod', type: 'createInvitation', occurredAtMs: now, info: { invitations: [
		expect.objectContaining({ id: 'ticket1', createdById: 'mod', pendingUserId: null }), expect.objectContaining({ id: 'ticket2', createdById: 'mod', pendingUserId: null }),
	] } });
	expect(f.ports.loadUsers).toHaveBeenCalledOnce();
});
test('starts independent inserts and skips log after partial failure', async () => {
	const f = fixture();
	vi.mocked(f.ports.insert).mockRejectedValueOnce(new Error('first failed'));
	await expect(f.app.execute('create', f.access(), { count: 3 }, now)).rejects.toThrow('first failed');
	expect(f.ports.insert).toHaveBeenCalledTimes(3);
	expect(f.ports.audit).not.toHaveBeenCalled();
});
test('checks date strings after moderator authorization and permits empty and expired values', async () => {
	const f = fixture();
	await expect(f.app.execute('create', f.access(), { expiresAt: 'bad' }, now)).rejects.toHaveProperty('code', 'INVALID_DATE_TIME');
	expect(f.ports.insert).not.toHaveBeenCalled();
	expect(await f.app.execute('create', f.access(), { expiresAt: '' }, now)).toMatchObject([{ expiresAt: null }]);
	vi.mocked(f.ports.readActor).mockResolvedValue({ isSuspended: false, isModerator: false, isAdministrator: false });
	await expect(f.app.execute('create', f.access(), { count: 0 }, now)).rejects.toHaveProperty('reason', 'MODERATOR_REQUIRED');
});
test('list passes default offset and filter and renders the selected user snapshots', async () => {
	const f = fixture();
	await f.app.execute('list', f.access(), {}, now);
	expect(f.ports.listAdmin).toHaveBeenCalledWith({ limit: 30, offset: 0, type: 'all' }, now);
	expect(f.ports.loadUsers).toHaveBeenCalledWith([], 'mod', now);
});

test('creation user loading failure happens after saving all tickets and starting audit', async () => {
	const f = fixture();
	vi.mocked(f.ports.loadUsers).mockRejectedValue(new Error('user loading failed'));
	await expect(f.app.execute('create', f.access(), { count: 2 }, now)).rejects.toThrow('user loading failed');
	expect(f.ports.insert).toHaveBeenCalledTimes(2);
	expect(f.ports.audit).toHaveBeenCalledOnce();
	expect(vi.mocked(f.ports.audit).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(f.ports.loadUsers).mock.invocationCallOrder[0]);
});
