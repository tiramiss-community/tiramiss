/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { buildUserFeed } from '../../src/modules/user-feeds/public.js';

test('feed preserves local author links, privacy of counts, MFM, CW and item dates', () => {
	const feed = buildUserFeed({
		user: { id: 'u', username: 'alice', name: 'Alice', host: null, avatarId: null, avatarUrl: null, notesCount: 8, followingCount: 2, followersCount: 3, makeNotesHiddenBefore: null, makeNotesFollowersOnlyBefore: null },
		profile: { description: 'Hello', followingVisibility: 'followers', followersVisibility: 'public' },
		notes: [{ id: 'n', text: '**hi**', cw: 'CW', mentionedRemoteUsers: '[]', createdAt: 1000, image: undefined }],
	}, { url: 'https://local.test', iconUrl: null, now: 2000 }, 'json');
	expect(JSON.parse(feed)).toMatchObject({ title: 'Alice (@alice@local.test)', home_page_url: 'https://local.test/@alice', description: '8 Notes, ? Following, 3 Followers · Hello', items: [{ url: 'https://local.test/notes/n', content_html: '<b>hi</b>', summary: 'CW', date_modified: '1970-01-01T00:00:01.000Z' }] });
});

test('time hiding filters after the repository limit and zero threshold hides every current note', () => {
	const user = { id: 'u', username: 'alice', name: null, host: null, avatarId: null, avatarUrl: null, notesCount: 0, followingCount: 0, followersCount: 0, makeNotesHiddenBefore: 0, makeNotesFollowersOnlyBefore: null };
	const feed = buildUserFeed({ user, profile: { description: null, followingVisibility: 'public', followersVisibility: 'public' }, notes: [{ id: 'n', text: null, cw: null, mentionedRemoteUsers: '[]', createdAt: 1000 }] }, { url: 'https://local.test', iconUrl: null, now: 2000 }, 'json');
	expect(JSON.parse(feed).items).toEqual([]);
});
