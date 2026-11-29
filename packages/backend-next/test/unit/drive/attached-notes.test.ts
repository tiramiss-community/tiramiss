/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import { createAttachedNotes } from '../../../src/modules/drive/attached-notes.js';
import type { AttachedNotesPorts } from '../../../src/modules/drive/attached-notes.js';
import type { NoteFacts } from '../../../src/modules/note/public.js';

const access = () => createAccessRequest({ requireCredential: true, kind: 'read:drive' }, { userId: 'alice', native: true });

function setup(moderator = false) {
	let owner: string | undefined;
	let pageReads = 0;
	const ports: AttachedNotesPorts = {
		async readActor() {
			return { isModerator: moderator, isAdministrator: false, isSuspended: false };
		},
		async findFile(_id, ownerId) {
			owner = ownerId;
			return false;
		},
		async readPage() {
			pageReads++;
			return [];
		},
		reader: {
			async readNotes() {
				return [];
			},
			async readMaterials() {
				throw Error('must not pack');
			},
		},
		idFromDate: () => 'cursor',
	};
	return { ports, app: createAttachedNotes(ports), owner: () => owner, pageReads: () => pageReads };
}

test.each([false, true])('missing/foreign selection uses pinned error and moderator owner bypass %s', async moderator => {
	const fixture = setup(moderator);
	await expect(fixture.app.attachedNotes(access(), { fileId: 'file' }, 0)).rejects.toMatchObject({ code: 'NO_SUCH_FILE', id: 'c118ece3-2e4b-4296-99d1-51756e32d232' });
	expect(fixture.owner()).toBe(moderator ? undefined : 'alice');
	expect(fixture.pageReads()).toBe(0);
});
test('empty selection returns empty without reading pack materials', async () => {
	const fixture = setup();
	fixture.ports.findFile = async () => true;
	expect(await fixture.app.attachedNotes(access(), { fileId: 'file' }, 0)).toEqual([]);
});
test('valid 100-root pages split packing at the existing per-root guard and retain order', async () => {
	const fixture = setup();
	fixture.ports.findFile = async () => true;
	const note = (id: string, references = false): NoteFacts => ({ id, userId: 'alice', createdAtMs: 0, text: null, name: null, cw: null, localOnly: false, reactionAcceptance: null, visibleUserIds: [], replyUserId: null, channelId: null, renoteCount: 0, repliesCount: 0, clippedCount: 0, fileIds: [], reactions: {}, reactionPairs: [], tags: [], mentions: [], emojis: [], userHost: null, hasPoll: false, visibility: 'public', uri: null, url: null, replyId: references ? `${id}reply` : null, renoteId: references ? `${id}renote` : null });
	const roots = Array.from({ length: 100 }, (_, i) => note(String(i), true));
	fixture.ports.readPage = async () => roots;
	fixture.ports.reader.readNotes = async ids => ids.map(id => note(id));
	const sizes: number[] = [];
	fixture.ports.reader.readMaterials = async notes => {
		sizes.push(notes.size);
		return { notes, authors: new Map([['alice', { id: 'alice', host: null, requireSigninToViewContents: false, makeNotesHiddenBefore: null, makeNotesFollowersOnlyBefore: null, view: { id: 'alice' } }]]), files: new Map(), channels: new Map(), polls: new Map(), myReactions: new Map(), buffered: new Map(), followedAuthorIds: new Set(), emojiUrls: new Map(), localHost: 'example.test', ugcVisibilityForVisitor: 'all' };
	};
	const result = await fixture.app.attachedNotes(access(), { fileId: 'file', limit: 100 }, 0);
	expect(result.map(n => n.id)).toEqual(roots.map(n => n.id));
	expect(sizes).toEqual([150, 150]);
});
test('one oversized root and database errors still fail the whole response', async () => {
	const fixture = setup();
	fixture.ports.findFile = async () => true;
	fixture.ports.readPage = async () => [{ id: 'root', renoteId: 'next' } as NoteFacts];
	fixture.ports.reader.readNotes = async ids => ids.map(id => ({ id, renoteId: `${id}next` } as NoteFacts));
	await expect(fixture.app.attachedNotes(access(), { fileId: 'file' }, 0)).rejects.toThrow('NOTE_READ_BUDGET');
	fixture.ports.readPage = async () => {
		throw Error('database unavailable');
	};
	await expect(fixture.app.attachedNotes(access(), { fileId: 'file' }, 0)).rejects.toThrow('database unavailable');
});
