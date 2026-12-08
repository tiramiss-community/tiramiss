/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterEach, expect, test, vi } from 'vitest';
import { createClipManagement } from '../../../src/modules/clip/public.js';
import { InputInvalid, createAccessRequest } from '../../../src/modules/access/public.js';
import corpus from '../../../../../docs/superpowers/compatibility/clip-management/corpus.json' with { type: 'json' };
import observations from '../../../../../docs/superpowers/compatibility/clip-management/observations.json' with { type: 'json' };
import { createClipUpdates } from '../../../src/modules/clip/updates.js';
import type { ClipOperation, ClipRow } from '../../../src/modules/clip/public.js';
afterEach(() => vi.useRealTimers());
test('isolated update emits only the leading event; bursts trail three seconds after the final update', () => {
	vi.useFakeTimers();
	const events: unknown[] = [];
	const updates = createClipUpdates((id, type) => events.push([id, type]));
	updates.updated('single');
	vi.advanceTimersByTime(3000);
	expect(events).toEqual([['single', 'updated']]);
	updates.updated('burst');
	vi.advanceTimersByTime(2000);
	updates.updated('burst');
	vi.advanceTimersByTime(2999);
	expect(events).toHaveLength(2);
	vi.advanceTimersByTime(1);
	expect(events).toEqual([['single', 'updated'], ['burst', 'updated'], ['burst', 'updated']]);
	updates.updated('burst');
	expect(events).toHaveLength(4);
	updates.close();
	expect(vi.getTimerCount()).toBe(0);
});
test('delete cancels only its clip timer before deleted, including a previously scheduled trailing event', () => {
	vi.useFakeTimers();
	const events: unknown[] = [];
	const updates = createClipUpdates((id, type) => events.push([id, type]));
	updates.updated('a');
	updates.updated('a');
	updates.updated('b');
	updates.updated('b');
	updates.deleted('a');
	vi.advanceTimersByTime(3000);
	expect(events).toEqual([['a', 'updated'], ['b', 'updated'], ['a', 'deleted'], ['b', 'updated']]);
	updates.close();
});
for (const item of corpus.cases) {
	test(`management matches pinned source: ${item.id}`, async () => {
		let rows: ClipRow[] = corpus.rows.map(row => ({ ...row, lastClippedAt: row.lastClippedAt ? new Date(row.lastClippedAt) : null }));
		const events: Array<{
			id: string;
			type: string;
		}> = [];
		const expected = observations.cases.find(value => value.id === item.id)!;
		const fail = (operation: string) => {
			if ('fail' in item && item.fail === operation) {
				throw Error(`${operation} unavailable`);
			}
		};
		const application = createClipManagement({
			readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false, movedToUri: null }),
			readLimit: async () => 'limit' in item ? item.limit! : 5,
			count: async (userId) => rows.filter(row => row.userId === userId).length,
			find: async (id, userId) => rows.find(row => row.id === id && (userId === undefined || row.userId === userId)) ?? null,
			async insert(row) {
				fail('insert');
				rows.push(row);
				return row;
			},
			async update(id, change) {
				fail('update');
				rows = rows.map(row => row.id === id ? { ...row, ...Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)) } : row);
			},
			async delete(id) {
				fail('delete');
				rows = rows.filter(row => row.id !== id);
			},
			load: async (row, viewerId) => ({ user: { id: row.userId }, favoritedCount: row.id === corpus.newId ? 0 : 2, ...(viewerId === null ? {} : { isFavorited: row.id !== corpus.newId && viewerId === 'bob' }), ...(row.userId === viewerId ? { notesCount: row.id === corpus.newId ? 0 : 3 } : {}) }),
			updated: id => {
				events.push({ id, type: 'updated' });
			}, deleted: id => {
				events.push({ id, type: 'deleted' });
			},
			newId: () => corpus.newId, now: () => corpus.now, createdAtFromId: () => corpus.now,
		});
		const actorId = 'actorId' in item ? item.actorId : corpus.actorId;
		const operation = item.operation as ClipOperation;
		const access = createAccessRequest({ requireCredential: operation !== 'show', kind: operation === 'show' ? 'read:account' : 'write:account' }, actorId === null ? null : { userId: actorId!, native: true });
		let result: unknown, error: unknown;
		try {
			result = await application.execute(operation, access, structuredClone(item.input));
		} catch (caught) {
			const e = caught as Error & {
				code?: string;
				id?: string;
			};
			error = e.code ? { code: e.code, ...(e.id ? { id: e.id } : {}) } : caught instanceof InputInvalid ? { code: 'INVALID_PARAM' } : { message: e.message };
		}
		expect(JSON.parse(JSON.stringify({ id: item.id, result, error, rows, events }))).toEqual(expected);
	});
}
for (const item of corpus.timers) {
	test(`fake clock matches pinned source timer: ${item.id}`, () => {
		vi.useFakeTimers();
		vi.setSystemTime(0);
		const events: Array<{
			id: string;
			type: string;
			at: number;
		}> = [];
		const updates = createClipUpdates((id, type) => events.push({ id, type, at: Date.now() }));
		for (const step of item.steps) {
			if ('update' in step) {
				updates.updated(step.update!);
			} else if ('delete' in step) {
				updates.deleted(step.delete!);
			} else {
				vi.advanceTimersByTime(step.advance!);
			}
		}
		expect(events).toEqual(observations.timers.find(expected => expected.id === item.id)!.events);
		updates.close();
	});
}
