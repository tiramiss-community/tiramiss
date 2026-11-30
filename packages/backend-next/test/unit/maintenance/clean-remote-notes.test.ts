/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createCleanRemoteNotes } from '../../../src/modules/maintenance/public.js';
import type { CleanRemoteNotesDependencies } from '../../../src/modules/maintenance/public.js';

function fixture() {
	let cursor: string | null = '001';
	const dependencies: CleanRemoteNotesDependencies = {
		readSettings: async () => ({ enabled: true, maxDurationMs: 60000, expiryDays: 30 }),
		readCursor: async () => cursor,
		writeCursor: async value => {
			cursor = value;
		},
		minimumRoot: vi.fn(async () => '001'),
		candidates: vi.fn(async () => []),
		nextRoots: vi.fn(async () => []),
		deleteNotes: vi.fn(async () => {}),
		errorCode: error => (error as { code?: string }).code,
		now: () => 2000000000000, monotonicNow: () => 0,
		newId: () => '999', createdAtFromId: id => Number(id), sleep: async () => {},
	};
	return { dependencies, cursor: () => cursor };
}

test('disabled preserves the previous cursor without querying notes', async () => {
	const f = fixture();
	f.dependencies.readSettings = async () => ({ enabled: false, maxDurationMs: 60000, expiryDays: 30 });
	expect(await createCleanRemoteNotes(f.dependencies)()).toMatchObject({ skipped: true, cursor: '001', deletedCount: 0 });
	expect(f.dependencies.minimumRoot).not.toHaveBeenCalled();
});

test('end of scan clears the cursor; a completed batch stores only its root maximum', async () => {
	const f = fixture();
	vi.mocked(f.dependencies.candidates).mockResolvedValueOnce([
		{ id: '010', isBase: true, isRemovable: true },
		{ id: '050', isBase: false, isRemovable: true },
	]);
	const writes: (string | null)[] = [];
	f.dependencies.writeCursor = async value => {
		writes.push(value);
	};
	expect(await createCleanRemoteNotes(f.dependencies)()).toEqual({ deletedCount: 2, oldest: 10, newest: 50, cursor: null, skipped: false, transientErrors: 0 });
	expect(writes).toEqual(['010', null]);
	expect(f.dependencies.deleteNotes).toHaveBeenCalledWith(['010', '050']);
});

test('timeouts shrink 100 to 25 to 10 then save the eleventh lightweight root', async () => {
	const f = fixture();
	vi.mocked(f.dependencies.candidates).mockRejectedValueOnce({ code: '57014' }).mockRejectedValueOnce({ code: '57014' }).mockRejectedValueOnce({ code: '57014' });
	vi.mocked(f.dependencies.nextRoots).mockResolvedValue(Array.from({ length: 11 }, (_, i) => String(i + 1).padStart(3, '0')));
	expect((await createCleanRemoteNotes(f.dependencies)()).cursor).toBeNull();
	expect(vi.mocked(f.dependencies.candidates).mock.calls.map(([input]) => input.limit)).toEqual([100, 25, 10, 10]);
	expect(f.dependencies.nextRoots).toHaveBeenCalledWith({ cursorLeft: '001', newestLimit: '999', limit: 11 });
});

test('integrity failure advances cursor while other database failures leave it unchanged', async () => {
	for (const code of ['23503', '08006']) {
		const f = fixture();
		vi.mocked(f.dependencies.candidates).mockResolvedValueOnce([{ id: '010', isBase: true, isRemovable: true }]);
		vi.mocked(f.dependencies.deleteNotes).mockRejectedValueOnce({ code });
		if (code === '23503') {
			expect(await createCleanRemoteNotes(f.dependencies)()).toMatchObject({ transientErrors: 1, deletedCount: 0 });
		} else {
			await expect(createCleanRemoteNotes(f.dependencies)()).rejects.toEqual({ code });
			expect(f.cursor()).toBe('001');
		}
	}
});

test('duration zero retains the resumed cursor without executing a batch', async () => {
	const f = fixture();
	f.dependencies.readSettings = async () => ({ enabled: true, maxDurationMs: 0, expiryDays: 30 });
	expect(await createCleanRemoteNotes(f.dependencies)()).toMatchObject({ cursor: '001' });
	expect(f.dependencies.candidates).not.toHaveBeenCalled();
});

test.each([
	[6001, 1, 50], [999, 1, 150], [1000, 1, 100], [0, 5001, 50],
])('adapts a %d ms query with %d rows to limit %d', async (duration, length, nextLimit) => {
	const f = fixture();
	let time = 0;
	f.dependencies.monotonicNow = () => time++ === 0 ? 0 : duration;
	vi.mocked(f.dependencies.candidates).mockResolvedValueOnce(Array.from({ length }, (_, i) => ({ id: String(i + 10), isBase: true, isRemovable: false })));
	await createCleanRemoteNotes(f.dependencies)();
	expect(vi.mocked(f.dependencies.candidates).mock.calls[1][0].limit).toBe(nextLimit);
	expect(f.dependencies.deleteNotes).not.toHaveBeenCalled();
});

test('caps fast batches at 5000 roots and rechecks settings between every batch', async () => {
	const f = fixture();
	let calls = 0;
	vi.mocked(f.dependencies.candidates).mockImplementation(async () => {
		calls++;
		return calls < 16 ? [{ id: String(100 + calls), isBase: true, isRemovable: false }] : [];
	});
	await createCleanRemoteNotes(f.dependencies)();
	expect(vi.mocked(f.dependencies.candidates).mock.calls.at(-1)?.[0].limit).toBe(5000);
});

test('cursor write failure does not reverse a completed deletion or start a later batch', async () => {
	const f = fixture();
	vi.mocked(f.dependencies.candidates).mockResolvedValueOnce([{ id: '010', isBase: true, isRemovable: true }]);
	f.dependencies.writeCursor = async () => {
 throw Error('redis unavailable');
};
	await expect(createCleanRemoteNotes(f.dependencies)()).rejects.toThrow('redis unavailable');
	expect(f.dependencies.deleteNotes).toHaveBeenCalledOnce();
	expect(f.dependencies.candidates).toHaveBeenCalledOnce();
});
