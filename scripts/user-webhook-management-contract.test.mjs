/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('user webhook settings comparison preserves the executable corpus and source', () => {
	const directory = 'docs/superpowers/compatibility/user-webhook/management/';
	const corpusBytes = read(directory + 'corpus.json');
	const corpus = JSON.parse(corpusBytes);
	const observations = JSON.parse(read(directory + 'observations.json'));
	const operations = ['create', 'delete', 'list', 'show', 'update'];
	const pinned = '8e07cf085adf7009583d234a208e30436f020e26';
	assert.equal(JSON.parse(read('packages/backend-upstream/upstream-sync.json')).commit, pinned);
	assert.equal(corpus.upstreamCommit, pinned);
	assert.equal(observations.upstreamCommit, pinned);
	assert.deepEqual([...new Set(corpus.cases.map(item => item.operation))].sort(), operations);
	assert.deepEqual(observations.sources.map(source => source.path).sort(), [
		'packages/backend/src/models/_.ts',
		'packages/backend/src/models/Webhook.ts',
		'packages/backend/src/server/api/endpoint-base.ts',
		...operations.map(operation => `packages/backend/src/server/api/endpoints/i/webhooks/${operation}.ts`),
	].sort());
	assert.equal(hash(corpusBytes), observations.corpusSha256);
	assert.equal(new Set(corpus.cases.map(item => item.id)).size, corpus.cases.length);
	assert.deepEqual(observations.cases.map(item => item.id), corpus.cases.map(item => item.id));
	for (const { path, sha256 } of observations.sources) {
		assert.equal(hash(execFileSync('git', ['show', `${corpus.upstreamCommit}:${path}`], { cwd: root })), sha256, path);
	}
});

test('user webhook settings keep the historical inputs reversible', () => {
	for (const record of ['user-webhook-management', 'user-webhook-management-review']) {
		const { path } = JSON.parse(read(`scripts/compatibility-inputs/${record}.json`));
		const { files } = JSON.parse(read(path));
		for (const [input, binding] of Object.entries(files)) {
			const current = read(input);
			assert.equal(hash(projectParallelInput(input, current, binding.currentSha256)), binding.currentSha256, input);
			assert.equal(hash(projectParallelInput(input, current, binding.previousSha256)), binding.previousSha256, input);
		}
	}
});
