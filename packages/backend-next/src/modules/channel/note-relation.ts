/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

interface MiChannelNote {
	channelId: string | null;
	renote?: { channelId: string | null } | null;
}

export function isChannelRelated(note: MiChannelNote, channelIds: ReadonlySet<string>, ignoreAuthor = false): boolean {
	if (!ignoreAuthor && note.channelId !== null && channelIds.has(note.channelId)) {
		return true;
	}

	const renoteChannelId = note.renote?.channelId;
	return renoteChannelId != null && renoteChannelId !== note.channelId && channelIds.has(renoteChannelId);
}
