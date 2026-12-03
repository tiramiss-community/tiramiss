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
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const directory = 'docs/superpowers/compatibility/retention/';
test('retention source fixture hashes retain the pinned processor, endpoint and scheduler bytes', () => {
	const root = 'packages/backend-next/test/fixtures/retention/';
	const manifest = JSON.parse(read(root + 'manifest.json'));
	assert.equal(manifest.commit, '8e07cf085adf7009583d234a208e30436f020e26');
	for (const entry of Object.values(manifest.files)) {
		assert.equal(hash(read(root + entry.fixture)), entry.sha256);
	}
});
test('retention finite evidence binds the tested runtime inputs and their exact predecessors', () => {
	const receipt = JSON.parse(read(directory + 'verification.json'));
	assert.equal(receipt.upstreamFullServerMeasured, false);
	assert.deepEqual(receipt.tests, { unit: 44, integration: 10, process: 1, upstreamSync: 5 });
	assert.equal(receipt.status, 'PASS');
	for (const [path, expected] of Object.entries(receipt.inputSha256)) {
		assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
	}
	for (const [path, binding] of Object.entries(JSON.parse(read(directory + 'predecessor.json')).files)) {
		const current = projectParallelInput(path, read(path), binding.currentSha256);
		assert.equal(hash(current), binding.currentSha256, path);
		assert.equal(hash(projectParallelInput(path, current, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([current, Buffer.from('unrecorded drift')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift, path);
	}
});
test('shutdown observation followup preserves exact earlier tests and rejects further drift', () => {
	const receipt = JSON.parse(read(directory + 'shutdown-followup.json'));
	assert.equal(receipt.runtimeChanged, false);
	assert.deepEqual(receipt.runs.map(run => run.status), ['PASS', 'PASS', 'REJECTED']);
	for (const [path, binding] of Object.entries(JSON.parse(read(directory + 'shutdown-predecessor.json')).files)) {
		const current = projectParallelInput(path, read(path), binding.currentSha256);
		assert.equal(hash(current), receipt.inputSha256[path], path);
		assert.equal(hash(projectParallelInput(path, current, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([current, Buffer.from('unrecorded drift')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift, path);
	}
});
