/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { packNotePage } from './pack-note-page.js';
import type { NoteFacts, NoteFactsReader } from './model.js';
import type { PackManyReactionSource } from './pack-many-reactions.js';

export interface JoinedNotePage {
	roots: readonly { note: NoteFacts; hasJoinedReply: boolean; joinedRenote: NoteFacts | null }[];
	reader: Pick<NoteFactsReader, 'readNotes' | 'readMaterials'>;
}

export function packJoinedNotePage(page: JoinedNotePage, viewerId: string | null, now: number, idFromDate: (time: number) => string) {
	const sources = page.roots.map(({ note, hasJoinedReply, joinedRenote }): PackManyReactionSource => {
		if (joinedRenote && !hasJoinedReply && note.text === null && note.cw === null && note.fileIds.length === 0 && !note.hasPoll) {
			return { note: joinedRenote, skipAgeCheck: true };
		}
		return { note, skipAgeCheck: false };
	});
	return packNotePage(page.roots.map(({ note }) => note), page.reader, viewerId, now, { sources, olderThanId: idFromDate(now - 2000) });
}
