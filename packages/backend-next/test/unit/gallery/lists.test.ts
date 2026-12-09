/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createGalleryLists } from '../../../src/modules/gallery/lists-public.js';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import type { GalleryListPorts } from '../../../src/modules/gallery/lists-public.js';
const access = (userId = 'bob') => createAccessRequest({ requireCredential: true, kind: 'write:gallery-likes' }, { userId, native: true });

function fixture() {
	const row = { id: 'gallery', userId: 'alice', title: 'title', description: '', fileIds: [], tags: [], isSensitive: false, likedCount: 0, updatedAt: new Date(0) };
	let saved: { id: string } | null = null;
	const counts: number[] = [];
	const rankings: number[] = [];
	const ports: GalleryListPorts = {
		readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false, movedToUri: null, rateLimitFactor: 1 }),
		find: async () => row, newId: () => 'like', createdAtFromId: () => 0, now: () => 0,
		findLike: async () => saved,
		insertLike: async id => {
			saved = { id };
		}, deleteLike: async () => {
			saved = null;
		},
		startCountChange: (_id, amount) => {
			counts.push(amount);
		},
		updateRanking: async (_id, amount) => {
			rankings.push(amount); 
		},
		list: async () => [{ row, likeId: 'like' }],
		loadMany: async (_rows, viewer) => new Map([[row.id, { user: { id: 'alice' }, files: [], ...(viewer ? { isLiked: true } : {}) }]]),
		getRanking: async () => [row.id],
	};
	return { ports, counts, rankings, application: () => createGalleryLists(ports) };
}

test('saved gallery likes allow unlike/re-like and reject duplicate operations without duplicate count changes', async () => {
	const f = fixture(); const app = f.application();
	await app.mutate('like', access(), { postId: 'gallery' }, 0);
	await expect(app.mutate('like', access(), { postId: 'gallery' }, 0)).rejects.toMatchObject({ code: 'ALREADY_LIKED' });
	await app.mutate('unlike', access(), { postId: 'gallery' }, 0);
	await expect(app.mutate('unlike', access(), { postId: 'gallery' }, 0)).rejects.toMatchObject({ code: 'NOT_LIKED' });
	await app.mutate('like', access(), { postId: 'gallery' }, 0);
	expect(f.counts).toEqual([1, -1, 1]);
});
test('failed save is propagated without count update or implicit retry', async () => {
	const f = fixture(); let attempts = 0;
	f.ports.insertLike = async () => {
		attempts++; throw Error('save failed');
	};
	await expect(f.application().mutate('like', access(), { postId: 'gallery' }, 0)).rejects.toThrow('save failed');
	expect(attempts).toBe(1); expect(f.counts).toEqual([]);
});
test('my and user lists omit viewer-specific liked state, my-likes wraps the like ID', async () => {
	const f = fixture(); const app = f.application();
	for (const operation of ['my', 'users'] as const) {
		const result = await app.list(operation, access(), { userId: 'alice' }, 0);
		expect(result[0]).toHaveProperty('isLiked', true);
	}
	const likes = await app.list('likes', access(), {}, 0);
	expect(likes[0]).toMatchObject({ id: 'like', post: { id: 'gallery', isLiked: true } });
});

test('ranking failure retains saved like and prevents count change; exact three day boundary skips ranking', async () => {
	const f = fixture(); f.ports.updateRanking = async () => {
		throw Error('ranking failed'); 
	};
	await expect(f.application().mutate('like', access(), { postId: 'gallery' }, 0)).rejects.toThrow('ranking failed');
	expect(await f.ports.findLike('gallery', 'bob')).toEqual({ id: 'like' });
	expect(f.counts).toEqual([]);
	const old = fixture(); old.ports.now = () => 259200000; await old.application().mutate('like', access(), { postId: 'gallery' }, 259200000);
	expect(old.rankings).toEqual([]); expect(old.counts).toEqual([1]);
});

test('unknown and own post errors use the pinned Gallery codes and identifiers', async () => {
	const f = fixture();
	f.ports.find = async () => null;
	for (const [operation, id] of [['like', '56c06af3-1287-442f-9701-c93f7c4a62ff'], ['unlike', 'c32e6dd0-b555-4413-925e-b3757d19ed84']] as const) {
		await expect(f.application().mutate(operation, access(), { postId: 'missing' }, 0)).rejects.toMatchObject({ code: 'NO_SUCH_POST', id });
	}
	const own = fixture();
	await expect(own.application().mutate('like', access('alice'), { postId: 'gallery' }, 0)).rejects.toMatchObject({ code: 'YOUR_POST', id: 'f78f1511-5ebc-4478-a888-1198d752da68' });
});
test('featured filters and slices descending IDs before fetching rows and skips storage on empty rankings', async () => {
	const f = fixture(); let received: unknown;
	f.ports.getRanking = async () => ['aaa', 'ccc', 'bbb', 'missing'];
	f.ports.list = async (_operation, input) => {
		received = input.postIds; return []; 
	};
	await f.application().list('featured', access(), { untilId: 'ccc', limit: 1 }, 0);
	expect(received).toEqual(['bbb']);
	f.ports.getRanking = async () => [];
	f.ports.list = async () => {
		throw Error('must not fetch'); 
	};
	expect(await f.application().list('featured', access(), {}, 0)).toEqual([]);
});
test('unlike rank failure retains deletion and skips count; post-save clock determines eligibility', async () => {
	const f = fixture(); const app = f.application();
	await app.mutate('like', access(), { postId: 'gallery' }, 0);
	f.ports.updateRanking = async () => {
		throw Error('ranking failed'); 
	};
	await expect(app.mutate('unlike', access(), { postId: 'gallery' }, 0)).rejects.toThrow('ranking failed');
	expect(await f.ports.findLike('gallery', 'bob')).toBe(null);
	expect(f.counts).toEqual([1]);
	const delayed = fixture();
	delayed.ports.insertLike = async () => {
		delayed.ports.now = () => 259200000; 
	};
	await delayed.application().mutate('like', access(), { postId: 'gallery' }, 0);
	expect(delayed.rankings).toEqual([]); expect(delayed.counts).toEqual([1]);
});
