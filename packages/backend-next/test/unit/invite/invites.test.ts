/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createInvites, renderInvite } from '../../../src/modules/invite/public.js';
import { InputInvalid, createAccessRequest } from '../../../src/modules/access/public.js';
import type { InvitePorts } from '../../../src/modules/invite/public.js';
const now = 1800000000000;

function fixture() {
	const ports: InvitePorts = {
		readActor: vi.fn().mockResolvedValue({ isSuspended: false, isModerator: false, isAdministrator: false, policies: { canInvite: true, inviteLimit: 2, inviteLimitCycle: 60, inviteExpirationTime: 30 } }),
		count: vi.fn().mockResolvedValue(1), insert: vi.fn(async row => row), find: vi.fn().mockResolvedValue(null), delete: vi.fn().mockResolvedValue(undefined),
		list: vi.fn().mockResolvedValue([]), loadUsers: vi.fn().mockResolvedValue(new Map()),
		newId: date => `id${date}`, createdAtFromId: () => now, generateCode: () => 'CODE', now: () => now,
	};
	return { ports, app: createInvites(ports), access: () => createAccessRequest({ requireCredential: true, kind: 'write:invite-codes' }, { userId: 'alice', native: true }) };
}

test('creation uses cycle ID, expiration and authenticated owner', async () => {
	const f = fixture();
	expect(await f.app.execute('create', f.access(), { createdById: 'bob' }, now)).toMatchObject({ code: 'CODE', expiresAt: new Date(now + 1800000).toISOString(), createdBy: null, used: false });
	expect(f.ports.count).toHaveBeenCalledWith('alice', `id${now - 3600000}`);
	expect(f.ports.insert).toHaveBeenCalledWith(expect.objectContaining({ createdById: 'alice', expiresAt: new Date(now + 1800000) }));
});
test('limit clamps negative remaining, zero means unlimited and skips count', async () => {
	const f = fixture(); vi.mocked(f.ports.count).mockResolvedValue(3);
	expect(await f.app.execute('limit', f.access(), {}, now)).toEqual({ remaining: 0 });
	await expect(f.app.execute('create', f.access(), {}, now)).rejects.toHaveProperty('code', 'EXCEEDED_LIMIT_OF_CREATE_INVITE_CODE');
	vi.mocked(f.ports.readActor).mockResolvedValue({ isSuspended: false, isModerator: false, isAdministrator: false, policies: { canInvite: true, inviteLimit: 0, inviteLimitCycle: 1, inviteExpirationTime: 0 } });
	vi.mocked(f.ports.count).mockClear();
	expect(await f.app.execute('limit', f.access(), {}, now)).toEqual({ remaining: null });
	expect(f.ports.count).not.toHaveBeenCalled();
});
test('canInvite policy denies before input while administrator bypasses policy', async () => {
	const f = fixture();
	const actor = await f.ports.readActor('alice', now); actor.policies.canInvite = false;
	vi.mocked(f.ports.readActor).mockResolvedValue(actor);
	await expect(f.app.execute('delete', f.access(), {}, now)).rejects.toHaveProperty('code', 'ROLE_PERMISSION_DENIED');
	vi.mocked(f.ports.readActor).mockResolvedValue({ ...actor, isAdministrator: true });
	await expect(f.app.execute('delete', f.access(), {}, now)).rejects.toBeInstanceOf(InputInvalid);
});
test('rendering preserves nullable relations and usedAt truth independently of usedBy', () => {
	expect(renderInvite({ id: 'x', code: 'c', createdById: 'alice', usedById: null, usedAt: new Date(now), expiresAt: null }, now, new Map())).toMatchObject({ used: true, usedAt: new Date(now).toISOString(), createdBy: null, usedBy: null });
});

test('creation samples a fresh clock after count and separately for ID, expiry and code', async () => {
	const f = fixture();
	let clock = now + 59999;
	Object.assign(f.ports, { now: () => clock++ });
	vi.mocked(f.ports.count).mockImplementation(async () => {
		clock = now + 60001;
		return 0;
	});
	const generate = vi.spyOn(f.ports, 'generateCode');
	await f.app.execute('create', f.access(), {}, now);
	expect(f.ports.count).toHaveBeenCalledWith('alice', `id${now + 59999 - 3600000}`);
	expect(f.ports.insert).toHaveBeenCalledWith(expect.objectContaining({ id: `id${now + 60001}`, expiresAt: new Date(now + 60002 + 1800000) }));
	expect(generate).toHaveBeenCalledWith(now + 60003);
});
