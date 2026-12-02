/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createFlashLists } from '../../../src/modules/flash/lists-public.js';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import { loadPinnedFlash } from '../../helpers/pinned-flash.js';
import manifest from '../../../../../docs/superpowers/compatibility/flash-lists/source-manifest.json' with { type: 'json' };
import type { FlashListPorts } from '../../../src/modules/flash/lists-public.js';
const access = (userId = 'bob') => createAccessRequest({ requireCredential: true, kind: 'write:flash-likes' }, { userId, native: true });

function fixture() {
	const row = { id: 'flash', userId: 'alice', title: 'title', summary: '', script: '', permissions: [], visibility: 'private' as const, likedCount: 0, updatedAt: new Date(0) };
	let saved: { id: string } | null = null;
	const counts: number[] = [];
	const ports: FlashListPorts = {
		readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false, movedToUri: null, rateLimitFactor: 1 }),
		find: async () => row, newId: () => 'like', createdAtFromId: () => 0,
		findLike: async () => saved,
		insertLike: async id => {
			saved = { id };
		}, deleteLike: async () => {
			saved = null;
		},
		startCountChange: (_id, amount) => {
			counts.push(amount);
		},
		list: async () => [{ row, likeId: 'like' }],
		loadMany: async (_rows, viewer) => new Map([[row.id, { user: { id: 'alice' }, ...(viewer ? { isLiked: true } : {}) }]]),
	};
	return { ports, counts, application: () => createFlashLists(ports) };
}

test('pinned executable source and all metadata are bound to exact source bytes', () => {
	const pinned = loadPinnedFlash();
	expect(pinned.manifest).toEqual(manifest.files);
	expect(manifest.upstreamCommit).toBe('8e07cf085adf7009583d234a208e30436f020e26');
	for (const operation of ['like', 'unlike']) {
		expect(pinned.endpoints[operation].meta.prohibitMoved).toBe(true);
	}
});
test('saved private likes allow unlike/re-like and reject duplicate operations without duplicate count changes', async () => {
	const f = fixture(); const app = f.application();
	await app.mutate('like', access(), { flashId: 'flash' }, 0);
	await expect(app.mutate('like', access(), { flashId: 'flash' }, 0)).rejects.toMatchObject({ code: 'ALREADY_LIKED' });
	await app.mutate('unlike', access(), { flashId: 'flash' }, 0);
	await expect(app.mutate('unlike', access(), { flashId: 'flash' }, 0)).rejects.toMatchObject({ code: 'NOT_LIKED' });
	await app.mutate('like', access(), { flashId: 'flash' }, 0);
	expect(f.counts).toEqual([1, -1, 1]);
});
test('failed save is propagated without count update or implicit retry', async () => {
	const f = fixture(); let attempts = 0;
	f.ports.insertLike = async () => {
		attempts++; throw Error('save failed');
	};
	await expect(f.application().mutate('like', access(), { flashId: 'flash' }, 0)).rejects.toThrow('save failed');
	expect(attempts).toBe(1); expect(f.counts).toEqual([]);
});
test('my and user lists omit viewer-specific liked state, my-likes wraps the like ID', async () => {
	const f = fixture(); const app = f.application();
	for (const operation of ['my', 'users'] as const) {
		const result = await app.list(operation, access(), { userId: 'alice' }, 0);
		expect(result[0]).not.toHaveProperty('isLiked'); expect(result[0]).not.toHaveProperty('permissions');
	}
	const likes = await app.list('my-likes', access(), {}, 0);
	expect(likes[0]).toMatchObject({ id: 'like', flash: { id: 'flash', visibility: 'private', isLiked: true } });
});

test('empty my-likes preserves its no-packing behavior when material readers are unavailable', async () => {
	const f = fixture();
	f.ports.list = async () => [];
	f.ports.loadMany = async () => {
		throw Error('material reader unavailable');
	};
	expect(await f.application().list('my-likes', access(), {}, 0)).toEqual([]);
});
