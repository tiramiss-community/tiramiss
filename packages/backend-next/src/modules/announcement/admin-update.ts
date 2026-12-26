/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { ModerationLogEntry } from '../audit/public.js';
import type { AnnouncementDeleteSnapshot } from './admin-delete.js';

interface UpdateInput {
	id: string;
	title?: string;
	text?: string;
	imageUrl?: string | null;
	icon?: 'info' | 'warning' | 'error' | 'success';
	display?: 'normal' | 'banner' | 'dialog';
	forExistingUsers?: boolean;
	silence?: boolean;
	needConfirmationToRead?: boolean;
	isActive?: boolean;
	autoArchiveAt?: number | null;
}
export type AnnouncementUpdatePatch = Omit<UpdateInput, 'id' | 'autoArchiveAt'> & { updatedAt: Date; autoArchiveAt?: Date | null };
export class AnnouncementUpdateError extends Error {
	readonly code: string;
	readonly id: string;
	constructor(invalidDate = false) {
		super(invalidDate ? 'Invalid auto archive date.' : 'No such announcement.');
		this.code = invalidDate ? 'INVALID_AUTO_ARCHIVE_AT' : 'NO_SUCH_ANNOUNCEMENT';
		this.id = invalidDate ? '01b83d7b-2fd5-4d7c-86c4-d03144d16355' : 'd3aae5a7-6372-4cb4-b61c-f511ffc2d7cc';
	}
}
const input = compileInput<UpdateInput>({
	type: 'object', properties: {
		id: { type: 'string', format: 'misskey:id' }, title: { type: 'string', minLength: 1 }, text: { type: 'string', minLength: 1 },
		imageUrl: { type: 'string', nullable: true, minLength: 0 }, icon: { type: 'string', enum: ['info', 'warning', 'error', 'success'] },
		display: { type: 'string', enum: ['normal', 'banner', 'dialog'] }, forExistingUsers: { type: 'boolean' }, silence: { type: 'boolean' },
		needConfirmationToRead: { type: 'boolean' }, isActive: { type: 'boolean' }, autoArchiveAt: { type: 'integer', nullable: true },
	}, required: ['id'],
});
export function createAnnouncementAdminUpdate(ports: {
	readActor(id: string, now: number): Promise<AccessFacts>;
	find(id: string): Promise<AnnouncementDeleteSnapshot | null>;
	update(id: string, patch: AnnouncementUpdatePatch): Promise<void>;
	after(id: string): Promise<AnnouncementDeleteSnapshot>;
	clearArchive(id: string, date: Date): Promise<void>;
	scheduleArchive(id: string, date: Date): Promise<void>;
	findUser(id: string): Promise<{ username: string; host: string | null }>;
	audit(entry: ModerationLogEntry): void;
}) {
	return async (access: AccessRequest, raw: unknown, now: number): Promise<void> => {
		const actor = requireCredential(access.credential);
		access.authorizeFacts(await ports.readActor(actor.userId, now));
		const params = input(raw);
		const autoArchiveAt = params.autoArchiveAt != null ? new Date(params.autoArchiveAt) : params.autoArchiveAt;
		if (params.autoArchiveAt != null && (params.autoArchiveAt < 0 || Number.isNaN(autoArchiveAt?.getTime()))) {
			throw new AnnouncementUpdateError(true);
		}
		const before = await ports.find(params.id);
		if (before === null) {
			throw new AnnouncementUpdateError();
		}
		await ports.update(before.id, {
			updatedAt: new Date(now), title: params.title, text: params.text,
			// The pinned endpoint also clears the image when omitted or empty.
			imageUrl: params.imageUrl ? params.imageUrl : null,
			display: params.display, icon: params.icon, forExistingUsers: params.forExistingUsers, silence: params.silence,
			needConfirmationToRead: params.needConfirmationToRead, isActive: params.isActive, autoArchiveAt,
		});
		const after = await ports.after(before.id);
		if (before.autoArchiveAt?.getTime() !== after.autoArchiveAt?.getTime() || before.isActive !== after.isActive) {
			if (before.autoArchiveAt !== null) {
				await ports.clearArchive(before.id, before.autoArchiveAt);
			}
			if (after.isActive && after.autoArchiveAt !== null) {
				await ports.scheduleArchive(after.id, after.autoArchiveAt);
			}
		}
		const info: Record<string, unknown> = { announcementId: before.id, before, after };
		if (before.userId) {
			const user = await ports.findUser(before.userId);
			Object.assign(info, { userId: before.userId, userUsername: user.username, userHost: user.host });
		}
		ports.audit({ actorId: actor.userId, type: before.userId ? 'updateUserAnnouncement' : 'updateGlobalAnnouncement', info, occurredAtMs: now });
	};
}
