/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { Redis } from 'ioredis';

export async function readTimelineLists(redis: Redis, names: readonly string[]): Promise<string[][]> {
	const pipeline = redis.pipeline();
	for (const name of names) {
		pipeline.lrange(`list:${name}`, 0, -1);
	}
	const entries = await pipeline.exec();
	if (entries === null) {
		return [];
	}
	return entries.map(([error, ids]) => {
		if (error) {
			throw error;
		}
		return ids as string[];
	});
}
