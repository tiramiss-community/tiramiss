/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';

const directory = 'docs/superpowers/compatibility/chart-schedulers/';
const read = path => readFileSync(new URL('../' + path, import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

test('scheduler cleanup preserves exact historical component inputs and rejects unrecorded drift', () => {
	const record = JSON.parse(read(directory + 'predecessor.json'));
	for (const [path, binding] of Object.entries(record.files)) {
		assert.equal(sha(projectParallelInput(path, read(path), binding.previousSha256)), binding.previousSha256, path);
		const changed = Buffer.concat([read(path), Buffer.from('\nUNRECORDED_DRIFT\n')]);
		assert.notEqual(sha(projectParallelInput(path, changed, binding.previousSha256)), binding.previousSha256, path);
	}
});

test('scheduler evidence binds measured runtime inputs and successful logs without changing release approval', () => {
	const evidence = JSON.parse(read(directory + 'current-evidence.json'));
	assert.equal(evidence.runtimeRevision, '77a9f97a0a9380ff3891ff2636e88923fbf44501');
	assert.equal(evidence.productReleaseApproved, false);
	assert.deepEqual(evidence.runs.map(run => run.passed), [9, 25, 6, 5, null, null, null, null]);
	for (const [path, expected] of Object.entries(evidence.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), expected)), expected, path);
		const drift = Buffer.concat([read(path), Buffer.from('unrecorded later runtime input')]);
		assert.equal(projectParallelInput(path, drift, expected), drift, path);
	}
	for (const run of evidence.runs) {
		assert.equal(run.result, 'PASS');
		assert.equal(sha(read(run.log)), run.sha256, run.name);
	}
});

test('CI scheduler expectation changes preserve historical test inputs and reject unrecorded drift', () => {
	const component = JSON.parse(read(directory + 'ci-predecessor.json'));
	assert.equal(component.baseline, '36b882be4b468cf1fb8358665388034568ec9c36');
	for (const [path, binding] of Object.entries(component.files)) {
		assert.equal(sha(projectParallelInput(path, read(path), binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([read(path), Buffer.from('unrecorded CI input')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
	}
});

test('CI follow-up binds the original failure, fresh real dependency run and unchanged runtime', () => {
	const evidence = JSON.parse(read(directory + 'ci-validation.json'));
	assert.equal(evidence.baseRevision, '36b882be4b468cf1fb8358665388034568ec9c36');
	assert.equal(evidence.productReleaseApproved, false);
	for (const [path, expected] of Object.entries({ ...evidence.runtimeSourceInputs, ...evidence.inputs })) {
		assert.equal(sha(projectParallelInput(path, read(path), expected)), expected, path);
		const drift = Buffer.concat([read(path), Buffer.from('unrecorded later runtime input')]);
		assert.equal(projectParallelInput(path, drift, expected), drift, path);
	}
	assert.deepEqual(evidence.runs.map(run => run.passed), [30, null]);
	for (const run of evidence.runs) {
		assert.equal(run.result, 'PASS');
		assert.equal(sha(read(run.log)), run.sha256, run.name);
	}
	assert.equal(sha(read(evidence.originalFailure.log)), evidence.originalFailure.sha256);
	assert.match(read(evidence.originalFailure.log).toString(), /1 failed \| 27 skipped \(28\)/);
	assert.match(read(evidence.runs[0].log).toString(), /Tests\s+30 passed \(30\)/);
});
