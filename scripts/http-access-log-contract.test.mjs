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

test('access metadata preserves exact historical logger, config and HTTP inputs without accepting unknown drift', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/http-access-log.json'));
	assert.equal(sha(read(descriptor.path)), descriptor.sha256);
	const record = JSON.parse(read(descriptor.path));
	assert.equal(record.baseline, '85aef2b879a6676dfca4f9bb036036814464a232');
	assert.equal(Object.keys(record.files).length, 5);
	for (const [path, binding] of Object.entries(record.files)) {
		const actual = read(path);
		assert.equal(sha(projectParallelInput(path, actual, binding.currentSha256)), binding.currentSha256, path);
		assert.equal(sha(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([actual, Buffer.from('\nunknown drift')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift, path);
	}
});

test('the unmatched-route follow-up preserves its exact first-head inputs and rejects unknown drift', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/http-access-log-review.json'));
	assert.equal(sha(read(descriptor.path)), descriptor.sha256);
	const record = JSON.parse(read(descriptor.path));
	assert.equal(record.baseline, '2423093c186e0a1a819a844d522cd685e723d0e7');
	assert.equal(Object.keys(record.files).length, 4);
	for (const [path, binding] of Object.entries(record.files)) {
		const actual = read(path);
		assert.equal(sha(projectParallelInput(path, actual, binding.currentSha256)), binding.currentSha256, path);
		assert.equal(sha(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([actual, Buffer.from('\nunknown drift')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift, path);
	}
});
