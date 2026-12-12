/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { isPureRenote } from '../federation/public.js';
import { isVisibleForViewer } from '../note/public.js';
import { DraftError } from './errors.js';
import type { DraftContents, DraftValidationPorts } from './public.js';

export async function validateDraft(ports: DraftValidationPorts, userId: string, data: Partial<DraftContents>): Promise<void> {
	if (data.isActuallyScheduled) {
		if (data.scheduledAt == null) {
			throw new DraftError('requiresDate');
		}
		if (data.scheduledAt.getTime() < ports.now()) {
			throw new DraftError('pastDate');
		}
	}
	if (data.pollExpiresAt != null && data.pollExpiresAt.getTime() < ports.now()) {
		throw new DraftError('expiredPoll');
	}
	if (data.visibleUserIds?.length) {
		await ports.readVisibleUsers(data.visibleUserIds);
	}
	if (data.fileIds?.length && await ports.countOwnedFiles(userId, data.fileIds) !== data.fileIds.length) {
		throw new DraftError('file');
	}
	if (data.renoteId != null) {
		const renote = await ports.readNote(data.renoteId);
		if (renote === null) {
			throw new DraftError('renote');
		}
		if (isPureRenote(renote)) {
			throw new DraftError('pureRenote');
		}
		if (renote.userId !== userId && await ports.isBlocking(renote.userId, userId)) {
			throw new DraftError('blocked');
		}
		if (renote.visibility === 'specified' || (renote.visibility === 'followers' && renote.userId !== userId)) {
			throw new DraftError('renoteVisibility');
		}
		if (renote.channelId && renote.channelId !== data.channelId) {
			const channel = await ports.readChannel(renote.channelId, true);
			if (channel === null) {
				throw new DraftError('channel');
			}
			if (!channel.allowRenoteToExternal) {
				throw new DraftError('externalRenote');
			}
		}
	}
	if (data.replyId != null) {
		const reply = await ports.readNote(data.replyId);
		if (reply === null) {
			throw new DraftError('reply');
		}
		if (isPureRenote(reply)) {
			throw new DraftError('pureReply');
		}
		if (!isVisibleForViewer(reply, { id: userId, host: null }, false) &&
			!(reply.visibility === 'followers' && await ports.isFollowing(userId, reply.userId))) {
			throw new DraftError('invisibleReply');
		}
		if (reply.visibility === 'specified' && data.visibility !== 'specified') {
			throw new DraftError('specifiedReply');
		}
		if (reply.userId !== userId && await ports.isBlocking(reply.userId, userId)) {
			throw new DraftError('blocked');
		}
	}
	if (data.channelId != null && await ports.readChannel(data.channelId, false) === null) {
		throw new DraftError('channel');
	}
}
