/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { isPureRenote, isPureRenoteView } from '../../../src/modules/note-terms/pure-renote.js';

type RenoteColumns = Parameters<typeof isPureRenote>[0];
type RenoteView = Parameters<typeof isPureRenoteView>[0];

test.for<[string, Partial<RenoteColumns>]>([
	['text', { text: 'x' }],
	['cw', { cw: '' }],
	['reply', { replyId: 'reply' }],
	['poll', { hasPoll: true }],
	['files', { fileIds: ['file'] }],
])('a renote with %s is a quote, not a pure renote', ([, change]) => {
	const base: RenoteColumns = { renoteId: 'renote', text: null, replyId: null, cw: null, hasPoll: false, fileIds: [] };

	expect(isPureRenote(base)).toBe(true);
	expect(isPureRenote({ ...base, ...change })).toBe(false);
	expect(isPureRenote({ ...base, renoteId: null })).toBe(false);
});

test.for<[string, Partial<RenoteView>]>([
	['text', { text: 'x' }],
	['an empty text', { text: '' }],
	['cw', { cw: '' }],
	['reply', { replyId: 'reply' }],
	['poll', { poll: { choices: [] } }],
	['files', { fileIds: ['file'] }],
])('a streamed renote with %s is a quote, not a pure renote', ([, change]) => {
	expect(isPureRenoteView({ renoteId: 'renote', text: null, ...change })).toBe(false);
});

test.for<[string, RenoteView]>([
	['omitted', { renoteId: 'renote', text: null }],
	['null or empty', { renoteId: 'renote', text: null, cw: null, replyId: null, poll: null, fileIds: [] }],
])('a streamed renote whose other fields are %s is a pure renote', ([, note]) => {
	expect(isPureRenoteView(note)).toBe(true);
});

test.for<[string, RenoteView]>([
	['omitted', { text: null }],
	['null', { renoteId: null, text: null }],
])('a streamed note whose renote ID is %s is not a renote', ([, note]) => {
	expect(isPureRenoteView(note)).toBe(false);
});
