/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import type { AntennaPorts } from '../../../src/modules/antenna/public.js';
import { createAntennaManagement } from '../../../src/modules/antenna/public.js';

const input = { name: 'news', src: 'all', keywords: [['hello']], excludeKeywords: [], users: [], caseSensitive: false, withReplies: false, withFile: false };
const access = () => createAccessRequest({ requireCredential: true, kind: 'write:account' }, { userId: 'alice', native: true });

function setup() {
	const ports = {
		readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false, movedToUri: null as string | null }),
		readLimit: async () => 5, count: async () => 0,
		find: vi.fn<AntennaPorts['find']>(async () => null), list: async () => [], listOwned: async () => false,
		insert: vi.fn<AntennaPorts['insert']>(), update: vi.fn(), delete: vi.fn(), publish: vi.fn(),
		now: () => 1700000000000, newId: () => 'new', createdAtFromId: () => 1700000000000,
	};
	return { ports, app: createAntennaManagement(ports) };
}

test('empty keywords fail before role limit and persistence', async () => {
	const { ports, app } = setup();
	await expect(app.execute('create', access(), { ...input, keywords: [] })).rejects.toMatchObject({ code: 'EMPTY_KEYWORD', id: '53ee222e-1ddd-4f9a-92e5-9fb82ddb463a' });
	expect(ports.insert).not.toHaveBeenCalled();
});

test('role limit fails before missing list and persistence', async () => {
	const { ports, app } = setup();
	ports.readLimit = async () => 0;
	await expect(app.execute('create', access(), { ...input, src: 'list', userListId: 'missing' })).rejects.toMatchObject({ code: 'TOO_MANY_ANTENNAS' });
	expect(ports.insert).not.toHaveBeenCalled();
});

test('moved account cannot create or update but may delete/read', async () => {
	const { ports, app } = setup();
	ports.readActor = async () => ({ isSuspended: false, isModerator: false, isAdministrator: false, movedToUri: 'https://elsewhere.test/user' });
	for (const operation of ['create', 'update'] as const) {
		await expect(app.execute(operation, access(), {})).rejects.toMatchObject({ code: 'YOUR_ACCOUNT_MOVED' });
	}
	await expect(app.execute('delete', access(), { antennaId: 'missing' })).rejects.toMatchObject({ code: 'NO_SUCH_ANTENNA', id: 'b34dcf9d-348f-44bb-99d0-6c9314cfe2df' });
});

import corpus from '../../../../../docs/superpowers/compatibility/antenna-management/corpus.json' with { type: 'json' };
import observations from '../../../../../docs/superpowers/compatibility/antenna-management/observations.json' with { type: 'json' };
import { InputInvalid } from '../../../src/modules/access/public.js';
import type { AntennaRow, AntennaOperation } from '../../../src/modules/antenna/public.js';

for (const expected of observations.cases) {
	test(`fixed source contract: ${expected.id}`, async () => {
		const item = corpus.cases.find(row => row.id === expected.id)!;
		let rows = structuredClone(corpus.rows) as unknown as AntennaRow[];
		const events: { type: string; row: AntennaRow }[] = [];
		const failure = (operation: string) => {
			if ('fail' in item && item.fail === operation) {
				throw Error(`${operation} unavailable`);
			}
		};
		const app = createAntennaManagement({
			readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false, movedToUri: null }),
			readLimit: async () => 'limit' in item ? item.limit! : 5,
			count: async userId => rows.filter(row => row.userId === userId).length,
			find: async (id, userId) => {
				failure('find'); return structuredClone(rows.find(row => row.id === id && (userId === undefined || row.userId === userId)) ?? null);
			},
			list: async userId => {
				failure('find'); return rows.filter(row => row.userId === userId);
			},
			listOwned: async (id, userId) => corpus.lists.some(list => list.id === id && list.userId === userId),
			insert: async row => {
				failure('insert'); const saved: AntennaRow = { localOnly: false, excludeBots: false, excludeNotesInSensitiveChannel: false, isActive: true, ...row }; rows.push(saved); return saved;
			},
			update: async (id, change) => {
				failure('update'); rows = rows.map(row => row.id === id ? { ...row, ...change } : row);
			},
			delete: async id => {
				failure('delete'); rows = rows.filter(row => row.id !== id);
			},
			publish: (type, row) => events.push({ type, row }), now: () => corpus.now, newId: () => corpus.newId, createdAtFromId: () => corpus.now,
		});
		let result, error;
		try {
			result = await app.execute(item.operation as AntennaOperation, access(), structuredClone(item.input));
		} catch (caught) {
			const e = caught as Error & { code?: string; id?: string };
			error = e instanceof InputInvalid ? { code: 'INVALID_PARAM' } : e.code ? { code: e.code, id: e.id } : { message: e.message };
		}
		expect(JSON.parse(JSON.stringify({ id: item.id, result, error, rows, events }))).toEqual(expected);
	});
}

test('creation and update sample their write clock after awaited validation', async () => {
	const { ports, app } = setup();
	let now = 1700000000000;
	ports.now = () => now;
	ports.listOwned = async () => {
		now += 1000;
		return true;
	};
	const row: AntennaRow = { ...input, src: 'list', id: 'new', userId: 'alice', userListId: 'owned', lastUsedAt: new Date(now), isActive: true, localOnly: false, excludeBots: false, excludeNotesInSensitiveChannel: false };
	ports.insert.mockImplementation(async inserted => {
		expect(inserted.lastUsedAt.getTime()).toBe(now);
		return { ...row, ...inserted };
	});
	await app.execute('create', access(), { ...input, src: 'list', userListId: 'owned' });
	expect(ports.insert.mock.calls[0][0].lastUsedAt.getTime()).toBe(1700000001000);
	ports.find.mockResolvedValue(row);
	await app.execute('update', access(), { antennaId: 'new', userListId: 'owned' });
	expect(ports.update).toHaveBeenCalledWith('new', expect.objectContaining({ lastUsedAt: new Date(1700000002000) }));
});
