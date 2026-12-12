/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('user webhook settings comparison preserves the executable corpus and source', () => {
	const directory = 'docs/superpowers/compatibility/user-webhook/management/';
	const corpusBytes = read(directory + 'corpus.json');
	const corpus = JSON.parse(corpusBytes);
	const observations = JSON.parse(read(directory + 'observations.json'));
	assert.equal(observations.upstreamCommit, corpus.upstreamCommit);
	assert.equal(hash(corpusBytes), observations.corpusSha256);
	assert.equal(new Set(corpus.cases.map(item => item.id)).size, corpus.cases.length);
	assert.deepEqual(observations.cases.map(item => item.id), corpus.cases.map(item => item.id));
	for (const { path, sha256 } of observations.sources) {
		assert.equal(hash(execFileSync('git', ['show', `${corpus.upstreamCommit}:${path}`], { cwd: root })), sha256, path);
	}
});
