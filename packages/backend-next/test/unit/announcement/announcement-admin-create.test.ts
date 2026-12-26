/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createAnnouncementAdminCreate } from '../../../src/modules/announcement/admin-create.js';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import type { AnnouncementCreateRow, AnnouncementCreated } from '../../../src/modules/announcement/admin-create.js';
import type { ModerationLogEntry } from '../../../src/modules/audit/public.js';

const now = 1800000000000;
const access = () => createAccessRequest({ requireCredential: true, requireModerator: true, kind: 'write:admin:announcements' }, { userId: 'moderator', native: true });
const input = { title: 'Title', text: 'Body', imageUrl: null };

function setup() {
	const saved: AnnouncementCreateRow[] = [];
	const events: { userId: string | null; announcement: AnnouncementCreated }[] = [];
	const reservations: { id: string; date: Date }[] = [];
	const audits: ModerationLogEntry[] = [];
	const ports = {
		readActor: async () => ({ isSuspended: false, isModerator: true, isAdministrator: false }),
		insert: async (row: AnnouncementCreateRow) => {
			saved.push(row); return row;
		},
		scheduleArchive: async (id: string, date: Date) => {
			reservations.push({ id, date });
		},
		publish: (userId: string | null, announcement: AnnouncementCreated) => {
			events.push({ userId, announcement });
		},
		findUser: async (_id: string) => ({ username: 'recipient', host: null as string | null }),
		audit: (entry: ModerationLogEntry) => {
			audits.push(entry);
		},
		newId: () => 'created', createdAtFromId: () => now, now: () => now,
	};
	return { ports, saved, events, reservations, audits };
}

test('deadline passing between validation and construction saves inactive without event or reservation', async () => {
	const s = setup();
	let time = now;
	s.ports.now = () => time;
	s.ports.newId = () => {
		time = now + 1; return 'created';
	};
	const packed = await createAnnouncementAdminCreate(s.ports)(access(), { ...input, autoArchiveAt: now + 1, userId: 'recipient', silence: true });
	expect(s.saved[0]).toMatchObject({ isActive: false, autoArchiveAt: new Date(now + 1), silence: true });
	expect(s.events).toEqual([]);
	expect(s.reservations).toEqual([]);
	expect(s.audits[0]).toMatchObject({ type: 'createUserAnnouncement', info: { userId: 'recipient', announcement: { isActive: false } } });
	expect(packed).toMatchObject({ title: 'Title', forYou: false });
});
test('returned database snapshot controls publication and reservation', async () => {
	const s = setup();
	s.ports.insert = async row => ({ ...row, isActive: false });
	await createAnnouncementAdminCreate(s.ports)(access(), { ...input, autoArchiveAt: now + 10 });
	expect(s.events).toEqual([]);
	expect(s.reservations).toEqual([]);
	expect(s.audits[0].info?.announcement).toMatchObject({ isActive: false });
});
test('recipient lookup failure occurs after saved personal publication and prevents audit', async () => {
	const s = setup();
	s.ports.findUser = async () => {
		throw new Error('recipient gone');
	};
	await expect(createAnnouncementAdminCreate(s.ports)(access(), { ...input, userId: 'recipient' })).rejects.toThrow('recipient gone');
	expect(s.saved).toHaveLength(1);
	expect(s.events[0]).toMatchObject({ userId: 'recipient', announcement: { forYou: false } });
	expect(s.audits).toEqual([]);
});
test('extra request properties cannot override saved defaults or become database fields', async () => {
	const s = setup();
	await createAnnouncementAdminCreate(s.ports)(access(), { ...input, id: 'injected', isActive: false, updatedAt: 1, user: { id: 'other' } });
	expect(s.saved[0]).toMatchObject({ id: 'created', isActive: true, updatedAt: null });
	expect(s.saved[0]).not.toHaveProperty('user');
});
