/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiFollowing, MiMuting, MiUser, MiUserProfile } from 'backend-upstream/entities';
import { Brackets, In } from 'typeorm';
import type { EntityManager, SelectQueryBuilder } from 'typeorm';
import type { MiHashtagUsersInput, MiUsernameSearchInput, MiUserSearchInput } from '../../modules/search/users.js';

function escapeLike(value: string): string {
	return value.replace(/([\\%_])/g, '\\$1');
}

function filterOrigin<T extends MiUser | MiUserProfile>(query: SelectQueryBuilder<T>, column: 'user.host' | 'prof.userHost', origin: MiUserSearchInput['origin']) {
	if (origin === 'local') {
		query.andWhere(`${column} IS NULL`);
	} else if (origin === 'remote') {
		query.andWhere(`${column} IS NOT NULL`);
	}
}

const tagSortColumns = {
	follower: 'user.followersCount',
	createdAt: 'user.id',
	updatedAt: 'user.updatedAt',
} as const;

export function createUserSearchStore(manager: EntityManager, hostname: string) {
	const users = manager.getRepository(MiUser);
	const profiles = manager.getRepository(MiUserProfile);
	const followings = manager.getRepository(MiFollowing);
	const mutings = manager.getRepository(MiMuting);

	function eligibleUsers() {
		return users.createQueryBuilder('user').where('user.isSuspended = FALSE');
	}

	function searchActive(activeThreshold: Date) {
		return eligibleUsers().andWhere(new Brackets(where => {
			where.where('user.updatedAt IS NULL').orWhere('user.updatedAt > :activeThreshold', { activeThreshold });
		}));
	}

	function usernameQuery(input: MiUsernameSearchInput) {
		const query = eligibleUsers();
		if (input.username) {
			query.andWhere('user.usernameLower LIKE :username', { username: `${escapeLike(input.username.toLowerCase())}%` });
		}
		if (input.host === hostname || input.host === '.') {
			query.andWhere('user.host IS NULL');
		} else if (input.host) {
			query.andWhere('user.host LIKE :host', { host: `${escapeLike(input.host.toLowerCase())}%` });
		}
		return query;
	}

	async function searchByUsernameAndHost(input: MiUsernameSearchInput, viewerId: string | null, activeThreshold: Date) {
		const active = 'user.updatedAt > :activeThreshold';
		const inactive = 'user.updatedAt <= :activeThreshold';
		const missing = 'user.updatedAt IS NULL';
		const params = { activeThreshold };
		const activeQuery = usernameQuery(input);
		const inactiveQuery = usernameQuery(input).andWhere(inactive, params);
		const queries = [activeQuery, inactiveQuery];

		if (viewerId === null) {
			activeQuery.andWhere(new Brackets(where => where.where(missing).orWhere(active, params)));
		} else {
			const following = followings.createQueryBuilder('following').select('following.followeeId')
				.where('following.followerId = :followerId', { followerId: viewerId });
			const subquery = following.getQuery();
			for (const query of queries) {
				query.andWhere(`user.id NOT IN (${subquery})`).setParameters(following.getParameters());
			}
			activeQuery.andWhere(active, params);
			queries.unshift(
				usernameQuery(input).andWhere(`user.id IN (${subquery})`).setParameters(following.getParameters())
					.andWhere(active, params),
				usernameQuery(input).andWhere(`user.id IN (${subquery})`).setParameters(following.getParameters())
					.andWhere(new Brackets(where => where.where(missing).orWhere(inactive, params))),
			);
		}

		const ids = new Set<string>();
		for (const query of queries) {
			const rows = await query.select('user.id', 'id').orderBy('user.usernameLower', 'ASC')
				.limit(input.limit - ids.size).getRawMany<{ id: string }>();
			for (const row of rows) {
				ids.add(row.id);
			}
			if (ids.size === input.limit) {
				break;
			}
		}
		if (!ids.size) {
			return [];
		}
		// The source chooses membership by rank, then packMany(ids) loads it with an unordered findBy.
		return (await users.findBy({ id: In([...ids]) })).map(user => user.id);
	}

	async function search(input: MiUserSearchInput, viewerId: string | null, activeThreshold: Date) {
		const pattern = `%${escapeLike(input.query)}%`;
		const username = input.query.startsWith('@') && !input.query.includes(' ') && input.query.indexOf('@', 1) === -1;
		const muted = viewerId === null ? null : mutings.createQueryBuilder('muting').select('muting.muteeId')
			.where('muting.muterId = :muterId', { muterId: viewerId });
		const nameQuery = searchActive(activeThreshold).andWhere(new Brackets(where => {
			where.where('user.name ILIKE :query', { query: pattern });
			if (username) {
				where.orWhere('user.usernameLower LIKE :username', { username: `${escapeLike(input.query.slice(1).toLowerCase())}%` });
			} else if (/^\w{1,20}$/.test(input.query)) {
				where.orWhere('user.usernameLower LIKE :username', { username: `%${escapeLike(input.query.toLowerCase())}%` });
			}
		}));
		filterOrigin(nameQuery, 'user.host', input.origin);
		if (muted) {
			nameQuery.andWhere(`user.id NOT IN (${muted.getQuery()})`).setParameters(muted.getParameters());
		}
		const ordered = (query: SelectQueryBuilder<MiUser>) => query.select('user.id', 'id').orderBy('user.updatedAt', 'DESC', 'NULLS LAST')
			.limit(input.limit).offset(input.offset).getRawMany<{ id: string }>();
		const matches = await ordered(nameQuery);

		if (matches.length < input.limit) {
			const profile = profiles.createQueryBuilder('prof').select('prof.userId').where('prof.description ILIKE :query', { query: pattern });
			filterOrigin(profile, 'prof.userHost', input.origin);
			if (muted) {
				profile.andWhere(`prof.userId NOT IN (${muted.getQuery()})`).setParameters(muted.getParameters());
			}
			// The profile page uses the original limit and offset independently of the name page.
			const extra = await ordered(searchActive(activeThreshold)
				.andWhere(`user.id IN (${profile.getQuery()})`).setParameters(profile.getParameters()));
			matches.push(...extra);
		}
		return matches.map(row => row.id);
	}

	async function listHashtagUsers(input: MiHashtagUsersInput, aliveThreshold: Date) {
		const query = eligibleUsers().andWhere(':tag <@ user.tags', { tag: [input.tag] });
		filterOrigin(query, 'user.host', input.origin);
		if (input.state === 'alive') {
			query.andWhere('user.updatedAt > :aliveThreshold', { aliveThreshold });
		}
		const column = tagSortColumns[input.sort.slice(1) as keyof typeof tagSortColumns];
		const rows = await query.select('user.id', 'id').orderBy(column, input.sort.startsWith('+') ? 'DESC' : 'ASC')
			.limit(input.limit).offset(input.offset).getRawMany<{ id: string }>();
		return rows.map(row => row.id);
	}

	return { search, searchByUsernameAndHost, listHashtagUsers };
}
