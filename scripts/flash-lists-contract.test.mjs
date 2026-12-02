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
const directory = 'docs/superpowers/compatibility/flash-lists/';
const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
test('Flash list comparison binds the 12 exact pinned source files', () => {
	const manifest = JSON.parse(read(directory + 'source-manifest.json'));
	assert.equal(manifest.upstreamCommit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(Object.keys(manifest.files).length, 12);
	for (const [path, digest] of Object.entries(manifest.files)) {
		assert.equal(hash(execFileSync('git', ['show', `${manifest.upstreamCommit}:${path}`], { cwd: root })), digest, path);
	}
});
test('Flash lists preserve exact previous measured inputs and reject unrecorded drift', () => {
	const component = JSON.parse(read(directory + 'shared-component.json'));
	for (const [path, binding] of Object.entries(component.files)) {
		const actual = read(path);
		assert.equal(hash(projectParallelInput(path, actual, binding.currentSha256)), binding.currentSha256, path);
		assert.equal(hash(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([actual, Buffer.from('\nunrecorded drift\n')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
	}
});
test('Flash list receipt binds real successful runs and their exact product inputs', () => {
	const receipt = JSON.parse(read(directory + 'verification.json'));
	assert.equal(receipt.upstreamFullServerMeasured, false);
	assert.equal(receipt.integrationTests, 80);
	assert.equal(receipt.unitTests, 44);
	for (const [path, digest] of Object.entries(receipt.inputs)) {
		assert.equal(hash(projectParallelInput(path, read(path), digest)), digest, path);
	}
	for (const run of receipt.runs) {
		assert.equal(run.exitCode, 0, run.name);
		assert.equal(hash(read(run.log)), run.logSha256, run.name);
	}
});
