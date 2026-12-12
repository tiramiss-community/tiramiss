/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export type DraftErrorReason = 'missing' | 'draftLimit' | 'scheduledLimit' | 'requiresDate' | 'pastDate' | 'expiredPoll' |
	'file' | 'renote' | 'pureRenote' | 'blocked' | 'renoteVisibility' | 'channel' | 'externalRenote' |
	'reply' | 'pureReply' | 'invisibleReply' | 'specifiedReply' | 'moved' | 'rateLimit';

export class DraftError extends Error {
	constructor(readonly reason: DraftErrorReason, readonly info?: object) {
		super(reason);
	}
}
