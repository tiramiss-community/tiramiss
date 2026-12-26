/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { DiagnosticError } from '../application/diagnostic-error.js';
import type { MiFeaturedNoteScope, FeaturedNoteScore, MiFeaturedRankingReader } from '../modules/note/public.js';
import type { Redis } from 'ioredis';

const epoch = Date.parse('2023-01-01T00:00:00Z');

function rankingWindow(scope: MiFeaturedNoteScope, now: number) {
	const range = scope.kind === 'user' ? 604800000 : 259200000;
	const name = scope.kind === 'global' ? 'featuredGlobalNotesRanking'
		: scope.kind === 'channel' ? `featuredInChannelNotesRanking:${scope.channelId}`
			: `featuredPerUserNotesRanking:${scope.userId}`;
	return { name, range, window: Math.floor((now - epoch) / range) };
}

export function createFeaturedRanking(redis: Redis, currentTime: () => number) {
	const read: MiFeaturedRankingReader = async (scope, threshold) => {
		const { name, window } = rankingWindow(scope, currentTime());
		const results = await redis.pipeline()
			.zrange(`${name}:${window}`, 0, threshold, 'REV')
			.zrange(`${name}:${window - 1}`, 0, threshold, 'REV')
			.exec();
		if (results?.length !== 2) {
			throw new DiagnosticError('NOTE_FEATURED_RANKING_READ_FAILED', { name, window });
		}

		// FeaturedService keeps the first occurrence of each ID. Both windows must load before the API can cache the result.
		const ranking = new Set<string>();
		for (const [index, result] of results.entries()) {
			const [error, ids] = result ?? [];
			if (error || !Array.isArray(ids) || !ids.every(id => typeof id === 'string')) {
				throw new DiagnosticError('NOTE_FEATURED_RANKING_READ_FAILED', { name, window: window - index, error });
			}
			for (const id of ids) {
				ranking.add(id);
			}
		}
		return [...ranking];
	};

	return {
		read,
		async add(score: FeaturedNoteScore): Promise<void> {
			// Each independent MULTI observes its own execution time, as in FeaturedService.
			const { name, range, window } = rankingWindow(score, currentTime());
			const key = `${name}:${window}`;
			const result = await redis.multi().zincrby(key, 5, score.noteId).expire(key, range * 3 / 1000, 'NX').exec();
			// EXEC may resolve successfully while individual commands have failed.
			const failures = result?.flatMap(([error], index) => error ? [{ command: index === 0 ? 'zincrby' : 'expire', error }] : []) ?? [{ command: 'exec', error: new Error('Transaction aborted') }];
			if (failures.length > 0) {
				throw new DiagnosticError('NOTE_FEATURED_REDIS_FAILED', { kind: score.kind, noteId: score.noteId, key, failures });
			}
		},
	};
}
