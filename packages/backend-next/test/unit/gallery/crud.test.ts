/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import { createGallery, type GalleryRow } from '../../../src/modules/gallery/public.js';
const row: GalleryRow = { id: 'post', userId: 'alice', updatedAt: new Date(0), title: 'original', description: null, fileIds: ['file'], tags: [], isSensitive: true, likedCount: 2 };

function setup(actor = 'alice') {
	let saved = structuredClone(row);
	const audits: unknown[] = [];
	const application = createGallery({
		readActor: async () => ({ isSuspended: false, isModerator: actor === 'moderator', isAdministrator: false, movedToUri: null, rateLimitFactor: 1 }), limit: async () => { },
		find: async (id) => id === saved.id ? saved : null,
		ownedFiles: async (ids) => ids.filter(id => id === 'file'),
		insert: async (value) => (saved = { ...value, description: value.description ?? null, tags: [], likedCount: 0 }),
		update: async (id, userId, change) => {
			if (saved.id === id && saved.userId === userId) {
				saved = { ...saved, ...change };
			}
		},
		delete: async () => { }, ownerUsername: async () => 'alice', audit: entry => {
			audits.push(entry);
		},
		load: async (_post, viewer) => ({ user: { id: 'alice' }, files: [{ id: 'file' }], ...(viewer ? { isLiked: viewer === 'bob' } : {}) }),
		newId: () => 'newpost', now: () => 1000, createdAtFromId: () => 0,
	});
	return { application, access: createAccessRequest({ requireCredential: true, kind: 'write:gallery' }, { userId: actor, native: true }), saved: () => saved, audits };
}

test('create filters missing attachments, saves defaults, and includes viewer like state', async () => {
	const s = setup();
	expect(await s.application.create(s.access, { title: 'new', fileIds: ['missing', 'file'] }, 0)).toMatchObject({ id: 'newpost', fileIds: ['file'], description: null, isSensitive: false, isLiked: false });
	expect(s.saved().fileIds).toEqual(['file']);
});
test('update resets sensitivity by default and preserves omitted fields', async () => {
	const s = setup();
	expect(await s.application.update(s.access, { postId: 'post' }, 0)).toMatchObject({ title: 'original', description: null, fileIds: ['file'], isSensitive: false });
});
test('foreign update returns unchanged public row', async () => {
	const s = setup('bob');
	expect(await s.application.update(s.access, { postId: 'post', title: 'foreign' }, 0)).toMatchObject({ title: 'original', isSensitive: true, isLiked: true });
	expect(s.saved()).toEqual(row);
});
test('no owned attachment fails before insertion or update', async () => {
	const s = setup();
	await expect(s.application.create(s.access, { title: 'new', fileIds: ['missing'] }, 0)).rejects.toThrow();
	await expect(s.application.update(s.access, { postId: 'post', fileIds: ['missing'] }, 0)).rejects.toThrow();
	expect(s.saved()).toEqual(row);
});
test('moderator deletion logs snapshot; foreign deletion denied', async () => {
	const s = setup('moderator');
	await s.application.delete(s.access, { postId: 'post' }, 0);
	expect(s.audits).toMatchObject([{ type: 'deleteGalleryPost', info: { postId: 'post', postUserId: 'alice', post: row } }]);
	const foreign = setup('bob');
	await expect(foreign.application.delete(foreign.access, { postId: 'post' }, 0)).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
});
test('guest show omits like and empty tags, missing post has endpoint error', async () => {
	const s = setup();
	const guest = createAccessRequest({ requireCredential: false }, null);
	const shown = await s.application.show(guest, { postId: 'post' }, 0);
	expect(shown).not.toHaveProperty('isLiked');
	expect(shown).not.toHaveProperty('tags');
	await expect(s.application.show(guest, { postId: 'missing' }, 0)).rejects.toMatchObject({ code: 'NO_SUCH_POST', id: '1137bf14-c5b0-4604-85bb-5b5371b1cd45' });
});
