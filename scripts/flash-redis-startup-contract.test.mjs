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
const directory = 'docs/superpowers/compatibility/flash-lists/';
const read = path => readFileSync(new URL(path, root));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
test('startup queue-loss correction preserves the exact earlier resource input', () => {
	const component = JSON.parse(read(directory + 'startup-resource-component.json'));
	assert.deepEqual(Object.keys(component.files), ['packages/backend-next/src/platform/connect-resources.ts']);
	for (const [path, binding] of Object.entries(component.files)) {
		assert.equal(hash(execFileSync('git', ['show', `${component.baseline}:${path}`], { cwd: root })), binding.previousSha256);
		const actual = read(path);
		assert.equal(hash(projectParallelInput(path, actual, binding.currentSha256)), binding.currentSha256);
		assert.equal(hash(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256);
		const drift = Buffer.concat([actual, Buffer.from('\nunrecorded drift\n')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
	}
});
test('startup CI repair records real repeats, completed unit suite and process lifecycle checks', () => {
	const receipt = JSON.parse(read(directory + 'startup-resource-verification.json'));
	assert.equal(receipt.resourcesTestsPerIteration, 17);
	assert.equal(receipt.resourcesIterations, 5);
	assert.equal(receipt.unitPassed, 6104);
	assert.equal(receipt.unitSkipped, 1);
	assert.equal(receipt.processPassed, 31);
	for (const [path, digest] of Object.entries(receipt.inputs)) {
		assert.equal(hash(projectParallelInput(path, read(path), digest)), digest, path);
	}
	for (const run of receipt.runs) {
		assert.equal(run.exitCode, 0, run.name);
		assert.equal(hash(read(run.log)), run.logSha256, run.name);
	}
});
