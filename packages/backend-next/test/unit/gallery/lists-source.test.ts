/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { loadPinnedGalleryLists } from '../../helpers/pinned-gallery-lists.js';
const pinned = loadPinnedGalleryLists();
test('all executable oracle source bytes match the immutable source manifest', () => {
	expect(pinned.manifest.upstreamCommit).toBe('8e07cf085adf7009583d234a208e30436f020e26');
	expect(Object.keys(pinned.observed)).toHaveLength(12);
	for (const [path, entry] of Object.entries(pinned.manifest.files)) {
		expect(pinned.observed[path]).toBe(entry.sha256);
	}
});
test('pinned metadata fixes Gallery credential, moved and app scope rules', () => {
	for (const operation of ['like', 'unlike']) {
		expect(pinned.endpoints[operation].meta).toMatchObject({ requireCredential: true, prohibitMoved: true, kind: 'write:gallery-likes' });
	}
	expect(pinned.endpoints.my.meta).toMatchObject({ requireCredential: true, kind: 'read:gallery' });
	expect(pinned.endpoints.likes.meta).toMatchObject({ requireCredential: true, kind: 'read:gallery-likes' });
	for (const operation of ['posts', 'popular', 'featured', 'users']) {
		expect(pinned.endpoints[operation].meta.requireCredential).not.toBe(true);
	}
});
