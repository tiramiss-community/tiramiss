/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const directory = 'docs/superpowers/compatibility/user-list-browse/';

test('list browse/favorite reproduces literal fixed source with explicit doubles', () => {
	execFileSync(process.execPath, [directory + 'source-probe.mjs', '--check'], { cwd: root });
	const observation = JSON.parse(read(directory + 'observations.json'));
	assert.equal(observation.upstreamCommit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(observation.cases.length, 48);
	assert.equal(observation.corpusSha256, sha(read(directory + 'corpus.json')));
	assert.deepEqual(observation.access, {
		show: { requireCredential: false, kind: 'read:account', prohibitMoved: false },
		list: { requireCredential: false, kind: 'read:account', prohibitMoved: false },
		favorite: { requireCredential: true, kind: 'write:account', prohibitMoved: false },
		unfavorite: { requireCredential: true, kind: 'write:account', prohibitMoved: false },
	});
});

test('list browse/favorite additions preserve exact predecessor bytes and refuse unrecorded changes', () => {
	const records = ['predecessor.json', 'inventory-predecessor.json', 'review-predecessor.json', 'race-predecessor.json'].map(name => JSON.parse(read(directory + name)));
	for (const [path, binding] of records.flatMap(record => Object.entries(record.files))) {
		const bytes = read(path);
		assert.equal(sha(projectParallelInput(path, bytes, binding.previousSha256)), binding.previousSha256, path);
		const changed = Buffer.concat([bytes, Buffer.from('\n')]);
		assert.equal(projectParallelInput(path, changed, binding.previousSha256), changed, path);
	}
});

test('list browse/favorite receipt binds measured inputs and raw successful logs', () => {
	const evidence = JSON.parse(read(directory + 'current-evidence.json'));
	assert.equal(evidence.runtimeRevision, '40e03069b79af61d075404e338fac50b8e2e1750');
	assert.equal(evidence.upstreamFullServerMeasured, false);
	assert.equal(sha(read(evidence.previousEvidence.path)), evidence.previousEvidence.sha256);
	const previous = JSON.parse(read(evidence.previousEvidence.path));
	for (const [path, expected] of Object.entries(previous.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), expected)), expected, path);
	}
	for (const [path, expected] of Object.entries(evidence.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), expected)), expected, path);
	}
	for (const run of evidence.runs) {
		assert.equal(run.result, 'PASS');
		assert.equal(sha(read(run.log)), run.sha256, run.name);
	}
});
