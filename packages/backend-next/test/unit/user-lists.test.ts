/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { UpdateValuesMissingError } from 'typeorm';
import { createAccessRequest, InputInvalid } from '../../src/modules/access/public.js';
import { createUserLists } from '../../src/modules/user-list/public.js';
import corpus from '../../../../docs/superpowers/compatibility/user-lists/corpus.json' with { type: 'json' };
import observations from '../../../../docs/superpowers/compatibility/user-lists/observations.json' with { type: 'json' };
import type { UserListRow } from '../../src/modules/user-list/public.js';

for (const observation of observations.cases) {
	test(`list management matches fixed source: ${observation.id}`, async () => {
		const item = corpus.cases.find(item => item.id === observation.id)!;
		let rows: UserListRow[] = structuredClone(item.rows);
		let memberships = structuredClone(item.memberships ?? []);
		const fail = (op: string) => {
			if (item.fail === op) {
				throw Error(`${op} unavailable`);
			}
		};
		const application = createUserLists({
			readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false, movedToUri: null }),
			readLimit: async () => item.limit ?? 10,
			count: async userId => rows.filter(row => row.userId === userId).length,
			find: async (id, userId) => rows.find(row => row.id === id && (userId === undefined || row.userId === userId)) ?? null,
			insert: async row => {
				fail('insert'); const saved = { ...row, isPublic: false }; rows.push(saved); return saved;
			},
			update: async (id, change) => {
				fail('update'); if (Object.keys(change).length === 0) {
					throw new UpdateValuesMissingError();
				}
				rows = rows.map(row => row.id === id ? { ...row, ...change } : row);
			},
			delete: async id => {
				fail('delete'); rows = rows.filter(row => row.id !== id); memberships = memberships.filter(row => row.userListId !== id);
			},
			memberIds: async id => memberships.filter(row => row.userListId === id).map(row => row.userId),
			newId: () => corpus.newId,
			createdAtFromId: id => 946684800000 + parseInt(id.slice(0, 8), 36),
		});
		let result, error;
		try {
			result = await application.execute(item.operation as 'create' | 'update' | 'delete', createAccessRequest({ requireCredential: true, kind: 'write:account' }, { userId: corpus.actorId, native: true }), structuredClone(item.input), Date.UTC(2026, 0, 1));
		} catch (caught) {
			const e = caught as Error & { code?: string; id?: string };
			error = e instanceof InputInvalid ? { code: 'INVALID_PARAM' } : e.code ? { code: e.code, id: e.id } : { message: e.message };
		}
		expect(JSON.parse(JSON.stringify({ id: item.id, ...(error ? { error } : {}), ...(result ? { result } : {}), rows, memberships }))).toEqual(observation);
	});
}
