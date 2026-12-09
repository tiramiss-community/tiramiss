/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { galleryRankingWindow } from '../modules/gallery/lists-public.js';
import type { Redis } from 'ioredis';
const epoch = Date.parse('2023-01-01T00:00:00Z');
export function createGalleryRanking(redis: Redis, now: () => number) {
	const key = (window: number) => `featuredGalleryPostsRanking:${window}`;
	const currentWindow = () => Math.floor((now() - epoch) / galleryRankingWindow);
	let cache: string[] = [];
	let fetchedAt = 0;
	return {
		async updateRanking(id: string, amount: 1 | -1) {
			const name = key(currentWindow());
			// As in FeaturedService, EXEC command errors are not promoted to a rejected promise.
			await redis.multi().zincrby(name, amount, id).expire(name, galleryRankingWindow * 3 / 1000, 'NX').exec();
		},
		async getRanking() {
			if (fetchedAt !== 0 && now() - fetchedAt < 1800000) {
				return cache;
			}
			const window = currentWindow();
			const result = await redis.pipeline().zrange(key(window), 0, 100, 'REV', 'WITHSCORES').zrange(key(window - 1), 0, 100, 'REV', 'WITHSCORES').exec();
			const rankings = result ? result.map(r => (r[1] ?? []) as string[]) : [[], []];
			const ids = new Set<string>();
			for (const ranking of rankings) {
				for (let i = 0; i < ranking.length; i += 2) {
					ids.add(ranking[i]);
				}
			}
			cache = [...ids];
			fetchedAt = now();
			return cache;
		},
	};
}
