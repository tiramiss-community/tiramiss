/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { compileInput } from '../access/public.js';
import { normalizeHashtag } from '../hashtag/public.js';
import type { JsonObject } from '../note/public.js';
import type { MiDetailedUserReader } from '../user-detail/public.js';

const origins = ['combined', 'local', 'remote'] as const;
type Origin = typeof origins[number];
const tagSorts = ['+follower', '-follower', '+createdAt', '-createdAt', '+updatedAt', '-updatedAt'] as const;

export interface UserSearchInput {
	query: string;
	offset: number;
	limit: number;
	origin: Origin;
	detail: boolean;
}

export interface UsernameSearchInput {
	username?: string | null;
	host?: string | null;
	limit: number;
	detail: boolean;
}

export interface HashtagUsersInput {
	tag: string;
	limit: number;
	offset: number;
	sort: typeof tagSorts[number];
	state: 'all' | 'alive';
	origin: Origin;
}

interface UserSearchPorts {
	search(input: UserSearchInput, viewerId: string | null, activeThreshold: Date): Promise<string[]>;
	searchByUsernameAndHost(input: UsernameSearchInput, viewerId: string | null, activeThreshold: Date): Promise<string[]>;
	listHashtagUsers(input: HashtagUsersInput, aliveThreshold: Date): Promise<string[]>;
	canSearchUsers(userId: string, now: number): Promise<boolean>;
	detailed: Pick<MiDetailedUserReader, 'readMany'>;
	readLite(ids: readonly string[], viewerId: string | null, now: number): Promise<JsonObject[]>;
}

const limit = { type: 'integer', minimum: 1, maximum: 100, default: 10 };
const offset = { type: 'integer', default: 0 };
const detail = { type: 'boolean', default: true };
const searchInput = compileInput<UserSearchInput>({ type: 'object', properties: {
	query: { type: 'string' }, offset, limit, origin: { type: 'string', enum: origins, default: 'combined' }, detail,
}, required: ['query'] });
const usernameInput = compileInput<UsernameSearchInput>({ allOf: [
	{ anyOf: ['username', 'host'].map(key => ({
		type: 'object', properties: { [key]: { type: 'string', nullable: true } }, required: [key],
	})) },
	{ type: 'object', properties: { limit, detail } },
] });
const hashtagInput = compileInput<HashtagUsersInput>({ type: 'object', properties: {
	tag: { type: 'string' }, limit, offset, sort: { type: 'string', enum: tagSorts },
	state: { type: 'string', enum: ['all', 'alive'], default: 'all' },
	origin: { type: 'string', enum: origins, default: 'local' },
}, required: ['tag', 'sort'] });

const day = 24 * 60 * 60 * 1000;

export class UserSearchRoleDenied extends Error {
	constructor() {
		super('You are not assigned to a required role.');
	}
}

export class AnonymousUserSearch extends Error {
	constructor() {
		super("Cannot read properties of null (reading 'id')");
	}
}

export function createUserSearch(ports: UserSearchPorts) {
	async function pack(ids: string[], viewerId: string | null, detailed: boolean, now: number) {
		const users = detailed ? await ports.detailed.readMany(ids, viewerId, now) : await ports.readLite(ids, viewerId, now);
		const byId = new Map(users.map(user => [user.id, user]));
		// The separate name and profile result pages can contain the same user.
		return ids.flatMap(id => {
			const user = byId.get(id);
			return user ? [user] : [];
		});
	}

	return {
		async search(raw: unknown, viewerId: string | null, now: number) {
			if (viewerId === null) {
				throw new AnonymousUserSearch();
			}
			if (!await ports.canSearchUsers(viewerId, now)) {
				throw new UserSearchRoleDenied();
			}
			const input = searchInput(raw);
			const ids = await ports.search({ ...input, query: input.query.trim() }, viewerId, new Date(now - 30 * day));
			return pack(ids, viewerId, input.detail, now);
		},
		async searchByUsernameAndHost(raw: unknown, viewerId: string | null, now: number) {
			const input = usernameInput(raw);
			const ids = await ports.searchByUsernameAndHost(input, viewerId, new Date(now - 30 * day));
			return pack(ids, viewerId, input.detail, now);
		},
		async listHashtagUsers(raw: unknown, viewerId: string | null, now: number) {
			const input = hashtagInput(raw);
			const tag = normalizeHashtag(input.tag);
			if (/[\0\x08\x09\x1a\n\r"'\\\%]/.test(tag)) {
				throw new Error('Injection');
			}
			const ids = await ports.listHashtagUsers({ ...input, tag }, new Date(now - 5 * day));
			return pack(ids, viewerId, true, now);
		},
	};
}
