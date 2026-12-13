/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

type CorpusRow = {
	id: string; username: string; name: string | null; host: string | null; daysOld: number | null;
	followersCount: number; tag: string; suspended: boolean; token: string | null; profileHost: string | null;
	description: string | null;
};

export function fixtureRows(corpus: { rows: readonly CorpusRow[] }, now: number): {
	users: {
		id: string; username: string; usernameLower: string; name: string | null; host: string | null;
		updatedAt: Date | null; followersCount: number; tags: string[]; isSuspended: boolean; token: string | null;
	}[];
	profiles: { userId: string; userHost: string | null; description: string | null }[];
	followings: { id: string; followerId: string; followeeId: string; followeeHost: string | null }[];
	mutings: { id: string; muterId: string; muteeId: string; expiresAt: Date }[];
};
