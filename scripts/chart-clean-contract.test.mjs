/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';
const read = path => readFileSync(new URL('../' + path, import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const directory = 'docs/superpowers/compatibility/chart-clean/';

test('cleanup predecessors preserve exact historical inputs and reject unrecorded drift', () => {
	const record = JSON.parse(read(directory + 'predecessor.json'));
	for (const [path, binding] of Object.entries(record.files)) {
		assert.equal(sha(projectParallelInput(path, read(path), binding.previousSha256)), binding.previousSha256, path);
		const changed = Buffer.concat([read(path), Buffer.from('\nUNRECORDED_DRIFT\n')]);
		assert.notEqual(sha(projectParallelInput(path, changed, binding.previousSha256)), binding.previousSha256, path);
	}
});

test('all pinned cleanup schemas and processor failure cases remain explicit', () => {
	const source = JSON.parse(read(directory + 'source-observations.json'));
	assert.equal(source.upstreamCommit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(source.inputs.length, 15);
	assert.equal(source.series.length, 12);
	assert.equal(source.cases.length, 13);
	assert.deepEqual(source.series.filter(row => row.calls.length > 0).map(row => row.name), ['federation', 'activeUsers', 'perUserPv']);
	for (const series of source.series) {
		for (const call of series.calls) {
			assert.deepEqual(Object.values(call.columns), series.metrics.map(() => []));
			assert.equal(call.gt, Math.floor(source.now / 1000) - 259200);
			assert.equal(call.lt, Math.floor(source.now / 1000) - 86400);
		}
	}
	assert.deepEqual(source.cases[0].events, source.series.map(row => row.name));
	assert.equal(source.schedule.pattern, '0 0 * * *');
});

test('cleanup validation retains its original measured inputs and successful logs', () => {
	const evidence = JSON.parse(read(directory + 'current-evidence.json'));
	assert.equal(evidence.runtimeRevision, 'c9b094ecb85fa403bcd15d2bdfe2eaedd5cdf668');
	assert.equal(evidence.productReleaseApproved, false);
	for (const [path, expected] of Object.entries(evidence.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), expected)), expected, path);
	}
	assert.deepEqual(evidence.runs.map(run => run.passed), [26, null, null, null, 289, 33, 5, null]);
	for (const run of evidence.runs) {
		assert.equal(run.result, 'PASS');
		assert.equal(sha(read(run.log)), run.sha256, run.name);
	}
	const review = JSON.parse(read(directory + 'review-evidence.json'));
	assert.deepEqual(review.runs.map(run => run.passed), [7, 2, 3]);
	for (const [path, expected] of Object.entries(review.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), expected)), expected, path);
	}
	for (const run of review.runs) {
		assert.equal(sha(read(run.log)), run.sha256, run.name);
	}
});
