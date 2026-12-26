/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createAnnouncementAdminUpdate } from '../../../src/modules/announcement/admin-update.js';
import { createAccessRequest } from '../../../src/modules/access/public.js';

const now = 1800000000000;
const snapshot = { id: 'announcement', title: 'Title', text: 'Body', imageUrl: 'https://example.test/image', icon: 'info', display: 'normal', updatedAt: null as Date | null, userId: null as string | null, isActive: true, autoArchiveAt: new Date(now + 10000) as Date | null, forExistingUsers: true, needConfirmationToRead: true, silence: true };
const access = () => createAccessRequest({ requireCredential: true, requireModerator: true, kind: 'write:admin:announcements' }, { userId: 'moderator', native: true });

function ports() {
	return {
		readActor: vi.fn(async () => ({ isSuspended: false, isModerator: true, isAdministrator: false })),
		find: vi.fn(async () => snapshot as typeof snapshot | null),
		update: vi.fn(async (_id: string, _patch: object) => {}),
		after: vi.fn(async (_id: string) => ({ ...snapshot, autoArchiveAt: new Date(now + 20000) } as typeof snapshot)),
		clearArchive: vi.fn(async (_id: string, _date: Date) => {}), scheduleArchive: vi.fn(async (_id: string, _date: Date) => {}),
		findUser: vi.fn(async (_id: string) => ({ username: 'recipient', host: 'remote.example' as string | null })), audit: vi.fn(),
	};
}

test.each([false, true])('update saves before rescheduling then records full personal=%s snapshots', async personal => {
	const p = ports();
	p.find.mockResolvedValue({ ...snapshot, userId: personal ? 'recipient' : null });
	const steps: string[] = [];
	p.update.mockImplementation(async () => {
		steps.push('update');
	});
	p.after.mockImplementation(async () => {
		steps.push('after'); return { ...snapshot, autoArchiveAt: new Date(now + 20000) };
	});
	p.clearArchive.mockImplementation(async () => {
		steps.push('clearArchive');
	});
	p.scheduleArchive.mockImplementation(async () => {
		steps.push('scheduleArchive');
	});
	p.audit.mockImplementation(() => {
		steps.push('audit');
	});
	await createAnnouncementAdminUpdate(p)(access(), { id: snapshot.id, title: 'Updated', autoArchiveAt: now + 20000 }, now);
	expect(steps).toEqual(['update', 'after', 'clearArchive', 'scheduleArchive', 'audit']);
	expect(p.update).toHaveBeenCalledWith(snapshot.id, expect.objectContaining({ title: 'Updated', imageUrl: null, updatedAt: new Date(now), autoArchiveAt: new Date(now + 20000) }));
	expect(p.clearArchive).toHaveBeenCalledWith(snapshot.id, snapshot.autoArchiveAt);
	expect(p.audit).toHaveBeenCalledWith({ actorId: 'moderator', type: personal ? 'updateUserAnnouncement' : 'updateGlobalAnnouncement', occurredAtMs: now, info: { announcementId: snapshot.id, before: { ...snapshot, userId: personal ? 'recipient' : null }, after: await p.after(snapshot.id), ...(personal ? { userId: 'recipient', userUsername: 'recipient', userHost: 'remote.example' } : {}) } });
});
test('unchanged deadline and active state do not touch reservations', async () => {
	const p = ports(); p.after.mockResolvedValue(snapshot);
	await createAnnouncementAdminUpdate(p)(access(), { id: snapshot.id }, now);
	expect(p.clearArchive).not.toHaveBeenCalled(); expect(p.scheduleArchive).not.toHaveBeenCalled();
});
test.each([{ ...snapshot, isActive: false }, { ...snapshot, autoArchiveAt: null }])('disabling or clearing expiry cancels without new reservation', async after => {
	const p = ports(); p.after.mockResolvedValue(after);
	await createAnnouncementAdminUpdate(p)(access(), { id: snapshot.id }, now);
	expect(p.clearArchive).toHaveBeenCalled(); expect(p.scheduleArchive).not.toHaveBeenCalled();
});
test.each([-1, 8640000000000001])('invalid date %s is rejected before missing target lookup', async autoArchiveAt => {
	const p = ports();
	await expect(createAnnouncementAdminUpdate(p)(access(), { id: 'missing', autoArchiveAt }, now)).rejects.toMatchObject({ code: 'INVALID_AUTO_ARCHIVE_AT', id: '01b83d7b-2fd5-4d7c-86c4-d03144d16355' });
	expect(p.find).not.toHaveBeenCalled();
});
test('authorization precedes schema and missing lookup has the update-specific error', async () => {
	const p = ports(); p.readActor.mockResolvedValueOnce({ isSuspended: false, isModerator: false, isAdministrator: false });
	await expect(createAnnouncementAdminUpdate(p)(access(), {}, now)).rejects.toMatchObject({ reason: 'MODERATOR_REQUIRED' });
	p.find.mockResolvedValue(null);
	await expect(createAnnouncementAdminUpdate(p)(access(), { id: 'missing' }, now)).rejects.toMatchObject({ code: 'NO_SUCH_ANNOUNCEMENT', id: 'd3aae5a7-6372-4cb4-b61c-f511ffc2d7cc' });
});
test.each(['update', 'after', 'clearArchive', 'scheduleArchive', 'findUser'] as const)('%s failure prevents the later audit', async stage => {
	const p = ports(); p.find.mockResolvedValue({ ...snapshot, userId: 'recipient' }); p[stage].mockRejectedValueOnce(new Error(stage));
	await expect(createAnnouncementAdminUpdate(p)(access(), { id: snapshot.id }, now)).rejects.toThrow(stage);
	expect(p.audit).not.toHaveBeenCalled();
});
