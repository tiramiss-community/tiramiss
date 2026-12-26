/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createAnnouncementAdminDelete, AdminAnnouncementMissing } from '../../../src/modules/announcement/admin-delete.js';
import { createAccessRequest } from '../../../src/modules/access/public.js';

const now = 1800000000000;
const snapshot = { id: 'announcement', title: 'Title', text: 'Body', imageUrl: null, icon: 'info', display: 'normal', updatedAt: null, userId: null as string | null, isActive: false, autoArchiveAt: new Date(now) as Date | null, forExistingUsers: true, needConfirmationToRead: true, silence: true };
const access = () => createAccessRequest({ requireCredential: true, requireModerator: true, kind: 'write:admin:announcements' }, { userId: 'moderator', native: true });

function ports() {
	return {
		readActor: vi.fn(async () => ({ isSuspended: false, isModerator: true, isAdministrator: false })),
		find: vi.fn(async () => snapshot as typeof snapshot | null), remove: vi.fn(async (_id: string) => {}),
		clearArchive: vi.fn(async (_id: string, _date: Date) => {}),
		findUser: vi.fn(async (_id: string) => ({ username: 'recipient', host: 'remote.example' as string | null })),
		audit: vi.fn(),
	};
}

test.each([false, true])('deletes before clearing exact reservation and records full %s-target audit', async personal => {
	const p = ports();
	p.find.mockResolvedValue({ ...snapshot, userId: personal ? 'recipient' : null });
	const steps: string[] = [];
	p.remove.mockImplementation(async () => {
		steps.push('remove'); 
	});
	p.clearArchive.mockImplementation(async () => {
		steps.push('clear'); 
	});
	p.audit.mockImplementation(() => {
		steps.push('audit'); 
	});
	await createAnnouncementAdminDelete(p)(access(), { id: snapshot.id }, now);
	expect(steps).toEqual(['remove', 'clear', 'audit']);
	expect(p.clearArchive).toHaveBeenCalledExactlyOnceWith(snapshot.id, snapshot.autoArchiveAt);
	expect(p.audit).toHaveBeenCalledExactlyOnceWith({ actorId: 'moderator', type: personal ? 'deleteUserAnnouncement' : 'deleteGlobalAnnouncement', occurredAtMs: now, info: {
		announcementId: snapshot.id, announcement: { ...snapshot, userId: personal ? 'recipient' : null },
		...(personal ? { userId: 'recipient', userUsername: 'recipient', userHost: 'remote.example' } : {}),
	} });
});

test('undated deletion skips queue and global deletion skips recipient lookup', async () => {
	const p = ports();
	p.find.mockResolvedValue({ ...snapshot, autoArchiveAt: null });
	await createAnnouncementAdminDelete(p)(access(), { id: snapshot.id }, now);
	expect(p.clearArchive).not.toHaveBeenCalled();
	expect(p.findUser).not.toHaveBeenCalled();
});

test('authorization rejects malformed input before looking up the announcement', async () => {
	const p = ports();
	p.readActor.mockResolvedValue({ isSuspended: false, isModerator: false, isAdministrator: false });
	await expect(createAnnouncementAdminDelete(p)(access(), {}, now)).rejects.toMatchObject({ reason: 'MODERATOR_REQUIRED' });
	expect(p.find).not.toHaveBeenCalled();
});

test('missing target returns the delete-specific error without changes', async () => {
	const p = ports();
	p.find.mockResolvedValue(null);
	await expect(createAnnouncementAdminDelete(p)(access(), { id: 'missing' }, now)).rejects.toBeInstanceOf(AdminAnnouncementMissing);
	expect(p.remove).not.toHaveBeenCalled();
	expect(p.audit).not.toHaveBeenCalled();
});

test.each(['remove', 'clearArchive', 'findUser'] as const)('%s failure propagates and prevents later audit', async stage => {
	const p = ports();
	p.find.mockResolvedValue({ ...snapshot, userId: 'recipient' });
	p[stage].mockRejectedValueOnce(new Error(stage));
	await expect(createAnnouncementAdminDelete(p)(access(), { id: snapshot.id }, now)).rejects.toThrow(stage);
	expect(p.audit).not.toHaveBeenCalled();
	if (stage === 'remove') {
		expect(p.clearArchive).not.toHaveBeenCalled();
	}
});
