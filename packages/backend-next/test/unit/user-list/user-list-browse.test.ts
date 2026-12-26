/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createAccessRequest, InputInvalid } from '../../../src/modules/access/public.js';
import { createUserListBrowse } from '../../../src/modules/user-list/browse.js';
import corpus from '../../../../../docs/superpowers/compatibility/user-list-browse/corpus.json' with { type: 'json' };
import observations from '../../../../../docs/superpowers/compatibility/user-list-browse/observations.json' with { type: 'json' };
import type { UserListBrowseOperation } from '../../../src/modules/user-list/browse.js';

for (const observation of observations.cases) {
	test(`list reference/favorite matches fixed source: ${observation.id}`, async () => {
		const item = corpus.cases.find(item => item.id === observation.id)!;
		let favorites = structuredClone(item.favorites);
		const application = createUserListBrowse({
			readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false }),
			findUser: async id => item.users.find(row => row.id === id) ?? null,
			findList: async (id, ownerId) => item.rows.find(row => row.id === id && (ownerId === null ? row.isPublic : row.userId === ownerId)) ?? null,
			list: async (userId, publicOnly) => item.rows.filter(row => row.userId === userId && (!publicOnly || row.isPublic)),
			members: async ids => new Map(ids.map(id => [id, item.memberships.filter(row => row.userListId === id).map(row => row.userId)])),
			countFavorites: async id => favorites.filter(row => row.userListId === id).length,
			findFavorite: async (userListId, userId) => favorites.find(row => row.userListId === userListId && row.userId === userId) ?? null,
			insertFavorite: async row => {
				favorites.push(row);
			},
			deleteFavorite: async id => {
				favorites = favorites.filter(row => row.id !== id);
			},
			newId: () => corpus.newId,
			createdAtFromId: id => 946684800000 + parseInt(id.slice(0, 8), 36),
		});
		let result, error;
		try {
			result = await application.execute(item.operation as UserListBrowseOperation, createAccessRequest({ requireCredential: item.operation === 'favorite' || item.operation === 'unfavorite', kind: item.operation === 'favorite' || item.operation === 'unfavorite' ? 'write:account' : 'read:account' }, item.actor === null ? null : { userId: item.actor, native: true }), structuredClone(item.input));
		} catch (caught) {
			const e = caught as Error & { code?: string; id?: string };
			error = e instanceof InputInvalid ? { code: 'INVALID_PARAM' } : e.code ? { code: e.code, id: e.id } : { message: e.message };
		}
		expect(JSON.parse(JSON.stringify({ id: item.id, ...(error ? { error } : {}), ...(result !== undefined ? { result } : {}), favorites }))).toEqual(observation);
	});
}
