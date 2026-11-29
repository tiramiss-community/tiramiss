/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createAccessRequest, InputInvalid } from '../../../src/modules/access/public.js';
import { createNoteStateRead } from '../../../src/modules/note-state-read/public.js';
import type { DeltaNote, NoteStateReadPorts } from '../../../src/modules/note-state-read/public.js';

const publicAccess = () => createAccessRequest({ requireCredential: false }, null);
const note: DeltaNote = { id: 'targetnote', userId: 'author', userHost: null, visibility: 'public', visibleUserIds: [], replyUserId: null, mentions: [], reactions: { like: 2 } };

function fixture(overrides: Partial<NoteStateReadPorts> = {}) {
	return createNoteStateRead({
		readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false }),
		readStateNote: async id => ({ id, threadId: 'threadroot' }),
		hasFavorite: async (userId, noteId) => userId === 'viewer' && noteId === 'targetnote',
		hasThreadMute: async (userId, threadId) => userId === 'viewer' && threadId === 'threadroot',
		readSettings: async () => ({ ugcVisibilityForVisitor: 'public', enableReactionsBuffering: true }),
		readDeltaNotes: async () => [note],
		readViewer: async () => ({ host: null, followedAuthorIds: new Set() }),
		readDeltaMaterials: async () => ({ buffered: new Map([['targetnote', { like: -1, '👍': 3 }]]), emojiUrls: new Map(), localHost: 'example.test' }),
		...overrides,
	});
}

test('state binds both personal flags to the authenticated viewer and the stored thread', async () => {
	const application = fixture();
	const access = (userId: string) => createAccessRequest({ requireCredential: true, kind: 'read:account' }, { userId, native: true });
	expect(await application.state(access('viewer'), { noteId: 'targetnote' })).toEqual({ isFavorited: true, isMutedThread: true });
	expect(await application.state(access('other'), { noteId: 'targetnote' })).toEqual({ isFavorited: false, isMutedThread: false });
});

test('bulk adds buffered counts before normalization and leaves the fetched note untouched', async () => {
	expect(await fixture().bulk(publicAccess(), { noteIds: ['targetnote'] })).toEqual([{ id: 'targetnote', reactions: { '👍': 4 }, reactionEmojis: {} }]);
	expect(note.reactions).toEqual({ like: 2 });
});

test('bulk keeps only visible notes in repository order, rather than requested ID order', async () => {
	const application = fixture({ readDeltaNotes: async () => [
		{ ...note, id: 'second' }, { ...note, id: 'hidden', visibility: 'specified' }, { ...note, id: 'first' },
	] });
	expect((await application.bulk(publicAccess(), { noteIds: ['first', 'hidden', 'second', 'first'] })).map(value => value.id)).toEqual(['second', 'first']);
});

test.each([[], Array.from({ length: 101 }, () => 'targetnote'), ['invalid-id']])('bulk rejects invalid input before reading settings: %j', async noteIds => {
	const application = fixture({ readSettings: async () => {
			throw new Error('unexpected storage read');
		} });
	await expect(application.bulk(publicAccess(), { noteIds })).rejects.toBeInstanceOf(InputInvalid);
});
