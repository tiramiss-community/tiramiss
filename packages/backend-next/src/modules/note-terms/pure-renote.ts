/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
/** 本家 NoteCreateService の isRenote && !isQuote と同じ条件。空白だけの本文は保存のときに `null` になるので、作成の入力ではなく、保存した値を渡す。 */
export function isPureRenote(note: {
	renoteId: string | null;
	text: string | null;
	replyId: string | null;
	cw: string | null;
	hasPoll: boolean;
	fileIds: readonly string[];
}): boolean {
	return note.renoteId !== null
		&& note.text === null
		&& note.replyId === null
		&& note.cw === null
		&& !note.hasPoll
		&& note.fileIds.length === 0;
}

/** stream の応答は、値の無い項目を省くことがある。項目が無いことを、`null` や空の配列と同じに扱う。 */
export function isPureRenoteView(note: {
	renoteId?: string | null;
	text: string | null;
	cw?: string | null;
	fileIds?: readonly string[];
	replyId?: unknown;
	poll?: unknown;
}): boolean {
	return note.renoteId != null && note.text == null && note.cw == null && (note.fileIds?.length ?? 0) === 0 && note.replyId == null && note.poll == null;
}
