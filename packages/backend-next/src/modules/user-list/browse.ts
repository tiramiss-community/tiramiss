/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput, requireCredential } from '../access/public.js';
import { renderUserList, UserListError } from './public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { UserListRow } from './public.js';

export type UserListBrowseOperation = 'show' | 'list' | 'favorite' | 'unfavorite';

interface FavoriteRow {
	id: string;
	userListId: string;
	userId: string;
}

export interface UserListBrowsePorts {
	readActor(id: string): Promise<AccessFacts>;
	findUser(id: string): Promise<{ host: string | null } | null>;
	findList(id: string, ownerId: string | null): Promise<UserListRow | null>;
	list(userId: string, publicOnly: boolean): Promise<UserListRow[]>;
	members(ids: string[]): Promise<Map<string, string[]>>;
	countFavorites(userListId: string): Promise<number>;
	findFavorite(userListId: string, userId: string): Promise<FavoriteRow | null>;
	insertFavorite(row: FavoriteRow): Promise<void>;
	deleteFavorite(id: string): Promise<void>;
	newId(): string;
	createdAtFromId(id: string): number;
}

const listId = { type: 'string', format: 'misskey:id' };
const showInput = compileInput<{ listId: string; forPublic: boolean }>({ type: 'object', properties: { listId, forPublic: { type: 'boolean', default: false } }, required: ['listId'] });
const listInput = compileInput<{ userId?: string }>({ type: 'object', properties: { userId: listId } });
const favoriteInput = compileInput<{ listId: string }>({ type: 'object', properties: { listId }, required: ['listId'] });

export function createUserListBrowse(ports: UserListBrowsePorts) {
	return {
		async execute(operation: UserListBrowseOperation, access: AccessRequest, input: unknown) {
			let actorId = access.credential?.userId ?? null;
			if (operation === 'favorite' || operation === 'unfavorite') {
				actorId = requireCredential(access.credential).userId;
				access.authorizeFacts(await ports.readActor(actorId));
			}

			if (operation === 'list') {
				const ps = listInput(input);
				if (ps.userId !== undefined) {
					const user = await ports.findUser(ps.userId);
					if (user === null) {
						throw new UserListError('NO_SUCH_USER', 'a8af4a82-0980-4cc4-a6af-8b0ffd54465e', 'No such user.');
					}
					if (user.host !== null) {
						throw new UserListError('REMOTE_USER_NOT_ALLOWED', '53858f1b-3315-4a01-81b7-db9b48d4b79a', 'Not allowed to load the remote user\'s list');
					}
				} else if (actorId === null) {
					throw new UserListError('INVALID_PARAM', 'ab36de0e-29e9-48cb-9732-d82f1281620d', 'Invalid param.');
				}
				const rows = await ports.list(ps.userId ?? actorId!, ps.userId !== undefined);
				const members = await ports.members(rows.map(row => row.id));
				return rows.map(row => renderUserList(row, members.get(row.id) ?? [], ports.createdAtFromId));
			}

			if (operation === 'show') {
				const ps = showInput(input);
				const row = await ports.findList(ps.listId, ps.forPublic ? null : actorId);
				if (row === null) {
					throw new UserListError('NO_SUCH_LIST', '7bc05c21-1d7a-41ae-88f1-66820f4dc686', 'No such list.');
				}
				const additional = ps.forPublic ? {
					likedCount: await ports.countFavorites(row.id),
					isLiked: actorId === null ? false : await ports.findFavorite(row.id, actorId) !== null,
				} : {};
				const members = await ports.members([row.id]);
				return { ...renderUserList(row, members.get(row.id) ?? [], ports.createdAtFromId), ...additional };
			}

			const ps = favoriteInput(input);
			if (await ports.findList(ps.listId, null) === null) {
				throw new UserListError('NO_SUCH_USER_LIST', operation === 'favorite' ? '7dbaf3cf-7b42-4b8f-b431-b3919e580dbe' : 'baedb33e-76b8-4b0c-86a8-9375c0a7b94b', 'No such user list.');
			}
			const existing = await ports.findFavorite(ps.listId, actorId!);
			if (operation === 'favorite') {
				if (existing !== null) {
					throw new UserListError('ALREADY_FAVORITED', '6425bba0-985b-461e-af1b-518070e72081', 'The list has already been favorited.');
				}
				await ports.insertFavorite({ id: ports.newId(), userListId: ps.listId, userId: actorId! });
			} else {
				if (existing === null) {
					// The pinned endpoint uses ALREADY_FAVORITED for the missing-favorite error too.
					throw new UserListError('ALREADY_FAVORITED', '835c4b27-463d-4cfa-969b-a9058678d465', 'You have not favorited the list.');
				}
				await ports.deleteFavorite(existing.id);
			}
		},
	};
}
