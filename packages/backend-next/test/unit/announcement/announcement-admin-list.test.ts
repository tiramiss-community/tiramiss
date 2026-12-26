/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createAnnouncementAdminList } from '../../../src/modules/announcement/admin-list.js';
import { createAccessRequest } from '../../../src/modules/access/public.js';

const now = Date.parse('2026-12-03T00:00:00Z');
const access = () => createAccessRequest({ requireCredential: true, requireModerator: true, kind: 'read:admin:announcements' }, { userId: 'moderator', native: true });
const row = { id: 'announcement', updatedAt: null, title: 'Title', text: 'Text', imageUrl: null, icon: 'info', display: 'normal', needConfirmationToRead: true, silence: true, userId: null, isActive: true, autoArchiveAt: new Date(now), forExistingUsers: true, reads: 7 };
const ports = () => ({ readActor: vi.fn(async () => ({ isSuspended: false, isModerator: true, isAdministrator: false })), list: vi.fn(async () => [row]), idFromDate: (time: number) => `date${time}`, createdAtFromId: () => 0 });

test('admin list defaults to global active rows and renders expiration at the exact boundary', async () => {
	const dependencies = ports();
	const result = await createAnnouncementAdminList(dependencies)(access(), {}, now);
	expect(dependencies.list).toHaveBeenCalledWith({ status: 'active', userId: null, now: new Date(now), page: { order: 'DESC' }, limit: 10 });
	expect(result).toEqual([{ ...row, createdAt: new Date(0).toISOString(), autoArchiveAt: new Date(now).toISOString(), isActive: false }]);
});

test('passes archived/personal filters and shared exclusive pagination to the reader', async () => {
	const dependencies = ports();
	await createAnnouncementAdminList(dependencies)(access(), { status: 'archived', userId: 'target', sinceDate: 123, limit: 2 }, now);
	expect(dependencies.list).toHaveBeenCalledWith({ status: 'archived', userId: 'target', now: new Date(now), page: { sinceId: 'date123', order: 'ASC' }, limit: 2 });
});

test('authorization precedes invalid input and prevents data lookup', async () => {
	const dependencies = ports();
	dependencies.readActor.mockResolvedValue({ isSuspended: false, isModerator: false, isAdministrator: false });
	await expect(createAnnouncementAdminList(dependencies)(access(), { limit: 0 }, now)).rejects.toMatchObject({ reason: 'MODERATOR_REQUIRED' });
	expect(dependencies.list).not.toHaveBeenCalled();
});

test('read and rendering failures propagate rather than dropping individual announcements', async () => {
	const dependencies = ports();
	dependencies.list.mockRejectedValueOnce(new Error('reads unavailable'));
	await expect(createAnnouncementAdminList(dependencies)(access(), {}, now)).rejects.toThrow('reads unavailable');
	dependencies.createdAtFromId = () => NaN;
	await expect(createAnnouncementAdminList(dependencies)(access(), {}, now)).rejects.toThrow();
});
