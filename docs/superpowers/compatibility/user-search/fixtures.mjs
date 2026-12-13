/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export function fixtureRows(corpus, now) {
	const users = corpus.rows.map(row => ({
		id: row.id, username: row.username, usernameLower: row.username.toLowerCase(), name: row.name, host: row.host,
		updatedAt: row.daysOld === null ? null : new Date(now - row.daysOld * 86_400_000),
		followersCount: row.followersCount, tags: [row.tag], isSuspended: row.suspended, token: row.token,
	}));
	const profiles = corpus.rows.map(row => ({ userId: row.id, userHost: row.profileHost, description: row.description }));
	const followings = [2, 3, 4, 5].map((target, index) => ({
		id: `follower${index}`, followerId: users[0].id, followeeId: users[target].id,
		followeeHost: users[target].host,
	}));
	// The SQL filter includes expired mute rows until the cleanup job has deleted them.
	const mutings = [{ id: 'mute', muterId: users[0].id, muteeId: users[6].id, expiresAt: new Date(now - 60_000) }];
	return { users, profiles, followings, mutings };
}
