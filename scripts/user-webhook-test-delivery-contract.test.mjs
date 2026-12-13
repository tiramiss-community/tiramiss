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
const directory = 'docs/superpowers/compatibility/user-webhook/test-delivery/';

test('pinned user webhook test delivery tracks its input and literal source bytes', () => {
	const input = read(directory + 'corpus.json');
	const corpus = JSON.parse(input);
	const observations = JSON.parse(read(directory + 'observations.json'));
	assert.equal(corpus.upstreamCommit, JSON.parse(read('packages/backend-upstream/upstream-sync.json')).commit);
	assert.equal(observations.upstreamCommit, corpus.upstreamCommit);
	assert.equal(observations.corpusSha256, hash(input));
	assert.equal(new Set(corpus.cases.map(item => item.id)).size, corpus.cases.length);
	assert.deepEqual(observations.cases.map(item => item.id), corpus.cases.map(item => item.id));
	assert.deepEqual(observations.cases.filter(item => item.job).map(item => item.job.data.type), [
		'note', 'reply', 'renote', 'mention', 'follow', 'unfollow', 'followed',
	]);
	assert.ok(observations.cases.filter(item => item.job).every(item => item.job.opts.attempts === 1));
	for (const { path, sha256 } of observations.sources) {
		assert.equal(hash(execFileSync('git', ['show', `${corpus.upstreamCommit}:${path}`], { cwd: root })), sha256, path);
	}
});

test('user webhook test delivery retains historical inputs', () => {
	const { files } = JSON.parse(read(directory + 'predecessor.json'));
	for (const [path, binding] of Object.entries(files)) {
		const current = read(path);
		for (const target of [binding.currentSha256, binding.previousSha256]) {
			assert.equal(hash(projectParallelInput(path, current, target)), target, path);
		}
	}
});

test('user webhook test delivery inventory cites the measured implementation', () => {
	const evidence = JSON.parse(read(directory + 'evidence.json'));
	const inventory = JSON.parse(read('docs/superpowers/compatibility/backend-inventory/contracts.json'));
	assert.equal(evidence.issue, 444);
	assert.equal(evidence.sourceRevision, inventory.upstreamCommit);
	assert.equal(evidence.sourceObservations, JSON.parse(read(directory + 'observations.json')).cases.length);
	for (const [path, expected] of Object.entries(evidence.inputs)) {
		assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
	}
	for (const [status, ids] of [['verified', evidence.verifiedIds], ['partial', evidence.partialIds]]) {
		for (const id of ids) {
			const row = inventory.contracts.find(contract => contract.id === id);
			assert.equal(row?.status, status, id);
			assert.equal(row.evidenceRevision, evidence.implementationRevision, id);
		}
	}
});
