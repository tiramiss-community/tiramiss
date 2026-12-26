/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { ModerationLogEntry } from '../audit/public.js';
import type { AnnouncementRow } from './public.js';

export interface AnnouncementDeleteSnapshot extends AnnouncementRow {
	isActive: boolean;
	autoArchiveAt: Date | null;
	forExistingUsers: boolean;
}

export class AdminAnnouncementMissing extends Error {
	readonly code = 'NO_SUCH_ANNOUNCEMENT';
	readonly id = 'ecad8040-a276-4e85-bda9-015a708d291e';

	constructor() {
		super('No such announcement.');
	}
}

const input = compileInput<{ id: string }>({
	type: 'object', properties: { id: { type: 'string', format: 'misskey:id' } }, required: ['id'],
});

export function createAnnouncementAdminDelete(ports: {
	readActor(id: string, now: number): Promise<AccessFacts>;
	find(id: string): Promise<AnnouncementDeleteSnapshot | null>;
	remove(id: string): Promise<void>;
	clearArchive(id: string, date: Date): Promise<void>;
	findUser(id: string): Promise<{ username: string; host: string | null }>;
	audit(entry: ModerationLogEntry): void;
}) {
	return async (access: AccessRequest, raw: unknown, now: number): Promise<void> => {
		const actor = requireCredential(access.credential);
		access.authorizeFacts(await ports.readActor(actor.userId, now));
		const params = input(raw);
		const announcement = await ports.find(params.id);
		if (announcement === null) {
			throw new AdminAnnouncementMissing();
		}

		await ports.remove(announcement.id);
		if (announcement.autoArchiveAt !== null) {
			await ports.clearArchive(announcement.id, announcement.autoArchiveAt);
		}

		const info: Record<string, unknown> = { announcementId: announcement.id, announcement };
		if (announcement.userId) {
			const user = await ports.findUser(announcement.userId);
			Object.assign(info, { userId: announcement.userId, userUsername: user.username, userHost: user.host });
		}
		ports.audit({ actorId: actor.userId, type: announcement.userId ? 'deleteUserAnnouncement' : 'deleteGlobalAnnouncement', info, occurredAtMs: now });
	};
}
