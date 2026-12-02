/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { In, IsNull } from 'typeorm';
import { MiDriveFile, MiNote, MiUser, MiUserProfile } from 'backend-upstream/entities';
import { hiddenByTime } from '../../modules/note/visibility.js';
import { publicFileUrl } from '../../modules/drive/public.js';
import type { EntityManager } from 'typeorm';
import type { UserFeedReader } from '../../modules/user-feeds/public.js';
import type { PublicFileUrlOptions } from '../../modules/drive/public.js';

export function createUserFeedReader(manager: EntityManager, options: PublicFileUrlOptions & { createdAtFromId(id: string): number }): UserFeedReader {
	return {
		async user(usernameLower, host) {
			const row = await manager.getRepository(MiUser).findOneBy({ usernameLower, host: host ?? IsNull(), isSuspended: false, requireSigninToViewContents: false });
			if (row === null) {
				return null;
			}
			const { id, username, name, host: userHost, avatarId, avatarUrl, notesCount, followingCount, followersCount, makeNotesHiddenBefore, makeNotesFollowersOnlyBefore } = row;
			return { id, username, name, host: userHost, avatarId, avatarUrl, notesCount, followingCount, followersCount, makeNotesHiddenBefore, makeNotesFollowersOnlyBefore };
		},
		async facts(user, proxyRemoteFiles, now) {
			const profile = await manager.getRepository(MiUserProfile).findOneByOrFail({ userId: user.id });
			const notes = await manager.getRepository(MiNote).find({ where: { userId: user.id, renoteId: IsNull(), visibility: In(['public', 'home']) }, order: { id: 'DESC' }, take: 20 });
			const visible = notes.map(note => ({ note, createdAt: options.createdAtFromId(note.id) })).filter(({ createdAt }) => !hiddenByTime(user.makeNotesHiddenBefore, createdAt, now) && !hiddenByTime(user.makeNotesFollowersOnlyBefore, createdAt, now));
			const fileIds = [...new Set(visible.flatMap(({ note }) => note.fileIds))];
			const files = fileIds.length ? await manager.getRepository(MiDriveFile).findBy({ id: In(fileIds) }) : [];
			const projected = visible.map(({ note, createdAt }) => {
				const image = files.find(file => note.fileIds.includes(file.id) && file.type.startsWith('image/'));
				return { id: note.id, text: note.text, cw: note.cw, mentionedRemoteUsers: note.mentionedRemoteUsers, createdAt, image: image ? publicFileUrl(image, proxyRemoteFiles, options) : undefined };
			});
			return { user, profile: { description: profile.description, followingVisibility: profile.followingVisibility, followersVisibility: profile.followersVisibility }, notes: projected };
		},
	};
}
