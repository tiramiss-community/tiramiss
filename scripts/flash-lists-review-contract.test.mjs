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
test('review corrections preserve exact measured product and composition predecessors', () => {
	const component = JSON.parse(read(directory + 'review-component.json'));
	for (const [path, binding] of Object.entries(component.files)) {
		assert.equal(hash(execFileSync('git', ['show', `${component.baseline}:${path}`], { cwd: root })), binding.previousSha256);
		const actual = read(path);
		assert.equal(hash(projectParallelInput(path, actual, binding.currentSha256)), binding.currentSha256, path);
		assert.equal(hash(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([actual, Buffer.from('\nunrecorded drift\n')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
	}
});
test('the original product and composition measurements remain tied to their original bytes', () => {
	for (const name of ['verification.json', 'composition-verification.json']) {
		const receipt = JSON.parse(read(directory + name));
		for (const [path, digest] of Object.entries(receipt.inputs)) {
			assert.equal(hash(projectParallelInput(path, read(path), digest)), digest, `${name}: ${path}`);
		}
	}
});
test('Web review verification retains actual successful logs and explicitly bounded conclusions', () => {
	const receipt = JSON.parse(read(directory + 'review-verification.json'));
	assert.equal(receipt.upstreamFullServerMeasured, false);
	assert.equal(receipt.integrationTests, 83);
	assert.equal(receipt.unitTests, 64);
	for (const [path, digest] of Object.entries(receipt.inputs)) {
		assert.equal(hash(projectParallelInput(path, read(path), digest)), digest, path);
	}
	for (const run of receipt.runs) {
		assert.equal(run.exitCode, 0);
		assert.equal(hash(read(run.log)), run.logSha256, run.name);
	}
});
