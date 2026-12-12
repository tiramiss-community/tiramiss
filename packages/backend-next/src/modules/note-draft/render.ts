/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { renderNoteOrNull } from '../note/public.js';
import type { JsonObject, NoteViewMaterials } from '../note/public.js';
import type { Draft } from './public.js';

export function renderDraft(draft: Draft, materials: NoteViewMaterials, createdAt: number, now: number): JsonObject {
	const user = materials.authors.get(draft.userId);
	if (!user) {
		throw new Error('NOTE_DRAFT_AUTHOR_MISSING');
	}
	return {
		id: draft.id,
		createdAt: new Date(createdAt).toISOString(),
		scheduledAt: draft.scheduledAt?.getTime() ?? null,
		isActuallyScheduled: draft.isActuallyScheduled,
		userId: draft.userId,
		user: user.view,
		text: draft.text,
		cw: draft.cw,
		visibility: draft.visibility,
		localOnly: draft.localOnly,
		reactionAcceptance: draft.reactionAcceptance,
		visibleUserIds: draft.visibleUserIds,
		hashtag: draft.hashtag,
		fileIds: draft.fileIds,
		files: draft.fileIds.flatMap(id => materials.files.has(id) ? [materials.files.get(id)!] : []),
		replyId: draft.replyId,
		renoteId: draft.renoteId,
		channelId: draft.channelId,
		channel: draft.channelId ? materials.channels.get(draft.channelId) : undefined,
		poll: draft.hasPoll ? {
			choices: draft.pollChoices,
			multiple: draft.pollMultiple,
			expiresAt: draft.pollExpiresAt?.toISOString(),
			expiredAfter: draft.pollExpiredAfter,
		} : null,
		reply: draft.replyId ? renderNoteOrNull(draft.replyId, materials, draft.userId, now, false) : undefined,
		renote: draft.renoteId ? renderNoteOrNull(draft.renoteId, materials, draft.userId, now, true) : undefined,
	};
}
