/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
const directory = new URL('../../../../../docs/superpowers/compatibility/page-likes/', import.meta.url);
test('observations bind fixed modules and exact complete corpus, including persistence failures and concurrent likes', () => {
	const bytes = readFileSync(new URL('corpus.json', directory));
	const corpus = JSON.parse(bytes.toString()) as { cases: { id: string }[] };
	const observations = JSON.parse(readFileSync(new URL('observations.json', directory), 'utf8')) as { upstreamCommit: string; corpusSha256: string; manifest: { path: string }[]; cases: { id: string; countFailures: number; results: { error?: { code: string } }[] }[] };
	expect(observations.upstreamCommit).toBe('8e07cf085adf7009583d234a208e30436f020e26');
	expect(observations.corpusSha256).toBe(createHash('sha256').update(bytes).digest('hex'));
	expect(observations.cases.map(row => row.id)).toEqual(corpus.cases.map(row => row.id));
	for (const path of ['core/entities/PageEntityService.ts', 'core/entities/PageLikeEntityService.ts', 'core/QueryService.ts', ...['pages/like', 'pages/unlike', 'pages/featured', 'i/pages', 'i/page-likes', 'users/pages'].map(endpoint => `server/api/endpoints/${endpoint}.ts`)]) {
		expect(observations.manifest.map(row => row.path)).toContain('packages/backend/src/' + path);
	}
	expect(observations.cases.find(row => row.id === 'like-count-failure')).toMatchObject({ countFailures: 1, results: [{ status: 204 }] });
	expect(observations.cases.find(row => row.id === 'like-parallel-same')!.results).toEqual(expect.arrayContaining([{ status: 204 }, { error: { code: 'INTERNAL_ERROR' } }]));
});
