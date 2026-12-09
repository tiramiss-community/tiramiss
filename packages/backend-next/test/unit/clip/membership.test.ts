/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createClipMembership } from '../../../src/modules/clip/membership.js';
import { createAccessRequest, InputInvalid } from '../../../src/modules/access/public.js';
import corpus from '../../../../../docs/superpowers/compatibility/clip-membership/corpus.json' with { type: 'json' };
import observations from '../../../../../docs/superpowers/compatibility/clip-membership/observations.json' with { type: 'json' };
import type { ClipMembershipPorts, ClipMembershipOperation } from '../../../src/modules/clip/membership.js';

function fixture(item: typeof corpus.cases[number]) {
	const memberships = 'membership' in item ? [{ id: 'existing', clipId: item.input.clipId, noteId: item.input.noteId! }] : [];
	const favorites = 'favorite' in item ? [{ id: 'existing', clipId: item.input.clipId, userId: corpus.actorId }] : [];
	const effects: string[] = [], events: string[] = [], failures: string[] = [];
	let lastClippedAt: string | null = null, clippedCount = memberships.length;
	const fail = (name: string) => {
		if ('fail' in item && item.fail === name) {
			throw Error(`${name} unavailable`);
		}
	};
	const detached = (name: string, update: () => void) => {
		effects.push(name);
		try {
			fail(name);
			update();
		} catch (error) {
			failures.push((error as Error).message);
		}
	};
	const ports: ClipMembershipPorts = {
		readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false, movedToUri: null }),
		limit: async () => {},
		find: async (id, userId) => corpus.rows.find(row => row.id === id && (userId === undefined || row.userId === userId)) ?? null,
		readLimit: async () => 'limit' in item ? item.limit! : 5,
		countNotes: async id => memberships.filter(row => row.clipId === id).length,
		async insertMembership(row) {
			fail('insertMembership');
			if (memberships.some(value => value.clipId === row.clipId && value.noteId === row.noteId)) {
				return 'duplicate';
			}
			if (!['note', 'hidden'].includes(row.noteId)) {
				return 'missing-note';
			}
			memberships.push(row);
		},
		async removeMembership(clipId, noteId) {
			fail('removeMembership');
			const index = memberships.findIndex(row => row.clipId === clipId && row.noteId === noteId);
			if (index < 0) {
				return false;
			}
			memberships.splice(index, 1);
			return true;
		},
		touch: () => detached('touch', () => {
			lastClippedAt = new Date(corpus.now).toISOString();
		}),
		adjustCount: (_id, delta) => detached(delta === 1 ? 'increment' : 'decrement', () => {
			clippedCount += delta;
		}),
		updated: id => {
			events.push(id);
		},
		findFavorite: async (clipId, userId) => favorites.find(row => row.clipId === clipId && row.userId === userId) ?? null,
		async insertFavorite(row) {
			fail('insertFavorite');
			favorites.push(row);
		},
		async removeFavorite(id) {
			fail('removeFavorite');
			favorites.splice(favorites.findIndex(row => row.id === id), 1);
		},
		newId: () => 'generated', now: () => corpus.now,
	};
	return { ports, snapshot: () => ({ memberships, favorites, effects, events, lastClippedAt, clippedCount, failures }) };
}

for (const item of corpus.cases) {
	test(`matches fixed source result, persistence and detached effects: ${item.id}`, async () => {
		const { ports, snapshot } = fixture(item);
		const app = createClipMembership(ports);
		const access = createAccessRequest({ requireCredential: true, kind: item.operation.includes('favorite') ? 'write:clip-favorite' : 'write:account' }, { userId: corpus.actorId, native: true });
		let error: object | undefined;
		try {
			await app.execute(item.operation as ClipMembershipOperation, access, item.input);
		} catch (e) {
			const value = e as Error & { code?: string; id?: string };
			error = value.code ? { code: value.code, id: value.id } : e instanceof InputInvalid ? { code: 'INVALID_PARAM' } : { message: value.message };
		}
		const expected = observations.cases.find(row => row.id === item.id)!;
		expect(JSON.parse(JSON.stringify({ id: item.id, error, ...snapshot() }))).toEqual(expected);
	});
}
test('detached work is started without waiting for either auxiliary write', async () => {
	const { ports } = fixture(corpus.cases[0]);
	const touch = vi.fn(), increment = vi.fn();
	ports.touch = touch;
	ports.adjustCount = increment;
	await createClipMembership(ports).execute('add-note', createAccessRequest({ requireCredential: true }, { userId: 'alice', native: true }), { clipId: 'own', noteId: 'note' });
	expect(touch).toHaveBeenCalledWith('own', corpus.now);
	expect(increment).toHaveBeenCalledWith('note', 1);
});
