/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput, requireCredential } from '../access/public.js';
import { renderAnnouncement } from './public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { ModerationLogEntry } from '../audit/public.js';
import type { AnnouncementDeleteSnapshot } from './admin-delete.js';

interface CreateInput {
	title: string;
	text: string;
	imageUrl: string | null;
	icon: 'info' | 'warning' | 'error' | 'success';
	display: 'normal' | 'banner' | 'dialog';
	forExistingUsers: boolean;
	silence: boolean;
	needConfirmationToRead: boolean;
	userId: string | null;
	autoArchiveAt: number | null;
}

export type AnnouncementCreateRow = AnnouncementDeleteSnapshot & Pick<CreateInput, 'icon' | 'display'>;
export type AnnouncementCreated = ReturnType<typeof renderAnnouncement>;

export class AnnouncementCreateDateInvalid extends Error {
	readonly code = 'INVALID_AUTO_ARCHIVE_AT';
	readonly id = '2a892bd5-487d-46a2-a5fe-3d85ad51defe';

	constructor() {
		super('Invalid auto archive date.');
	}
}

const input = compileInput<CreateInput>({
	type: 'object', properties: {
		title: { type: 'string', minLength: 1 }, text: { type: 'string', minLength: 1 },
		imageUrl: { type: 'string', nullable: true, minLength: 0 },
		icon: { type: 'string', enum: ['info', 'warning', 'error', 'success'], default: 'info' },
		display: { type: 'string', enum: ['normal', 'banner', 'dialog'], default: 'normal' },
		forExistingUsers: { type: 'boolean', default: false }, silence: { type: 'boolean', default: false },
		needConfirmationToRead: { type: 'boolean', default: false },
		userId: { type: 'string', format: 'misskey:id', nullable: true, default: null },
		autoArchiveAt: { type: 'integer', nullable: true, default: null },
	}, required: ['title', 'text', 'imageUrl'],
});

export function createAnnouncementAdminCreate(ports: {
	readActor(id: string, now: number): Promise<AccessFacts>;
	insert(row: AnnouncementCreateRow): Promise<AnnouncementCreateRow>;
	scheduleArchive(id: string, date: Date): Promise<void>;
	publish(userId: string | null, announcement: AnnouncementCreated): void;
	findUser(id: string): Promise<{ username: string; host: string | null }>;
	audit(entry: ModerationLogEntry): void;
	newId(): string;
	createdAtFromId(id: string): number;
	now(): number;
}) {
	return async (access: AccessRequest, raw: unknown): Promise<AnnouncementCreated> => {
		const actor = requireCredential(access.credential);
		access.authorizeFacts(await ports.readActor(actor.userId, ports.now()));
		const params = input(raw);
		const autoArchiveAt = params.autoArchiveAt === null ? null : new Date(params.autoArchiveAt);
		if (params.autoArchiveAt !== null && (params.autoArchiveAt <= ports.now() || Number.isNaN(autoArchiveAt?.getTime()))) {
			throw new AnnouncementCreateDateInvalid();
		}

		const id = ports.newId();
		const announcement = await ports.insert({
			id, updatedAt: null, title: params.title, text: params.text, imageUrl: params.imageUrl ? params.imageUrl : null,
			icon: params.icon, display: params.display, forExistingUsers: params.forExistingUsers, silence: params.silence,
			needConfirmationToRead: params.needConfirmationToRead, userId: params.userId,
			autoArchiveAt, isActive: autoArchiveAt === null || autoArchiveAt.getTime() > ports.now(),
		});
		const packed = renderAnnouncement(announcement, null, undefined, ports.createdAtFromId(announcement.id));
		if (announcement.isActive && announcement.autoArchiveAt !== null) {
			await ports.scheduleArchive(announcement.id, announcement.autoArchiveAt);
		}
		if (announcement.isActive) {
			ports.publish(params.userId, packed);
		}

		const info: Record<string, unknown> = { announcementId: announcement.id, announcement };
		if (params.userId) {
			const user = await ports.findUser(params.userId);
			Object.assign(info, { userId: params.userId, userUsername: user.username, userHost: user.host });
		}
		ports.audit({ actorId: actor.userId, type: params.userId ? 'createUserAnnouncement' : 'createGlobalAnnouncement', info, occurredAtMs: ports.now() });
		return packed;
	};
}
