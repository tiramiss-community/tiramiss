/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { postSaveFixturePath, validatePostSaveIdleFixture } from './url-preview-fixture-evidence.mjs';
import { projectParallelInput } from './parallel-inputs.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('explicit non-quiet post-save test logger preserves the sealed idle fixture and rejects unknown drift', () => {
	const receipt = JSON.parse(read('docs/superpowers/compatibility/actor-emoji-cache/post-save-idle-fixture-evidence.json'));
	const current = read(postSaveFixturePath);
	assert.notEqual(hash(current), receipt.inputs[postSaveFixturePath]);
	const historical = validatePostSaveIdleFixture(undefined, read, () => null);
	assert.equal(hash(historical), receipt.predecessor.previousSha256);
	for (const bytes of [Buffer.concat([current, Buffer.from('\nunknown drift')]), Buffer.from(historical)]) {
		assert.throws(() => validatePostSaveIdleFixture(undefined, path => path === postSaveFixturePath ? bytes : read(path), () => null), /measured input drift/);
	}
});

test('review follow-up retains exact input transitions, successful runs and the original receipt', () => {
	const directory = 'docs/superpowers/compatibility/log-environment/';
	const receipt = JSON.parse(read(directory + 'review-verification.json'));
	assert.equal(receipt.issueComplete, false);
	assert.equal(receipt.productReleaseApproved, false);
	assert.equal(hash(read(directory + 'verification.json')), receipt.originalReceiptSha256);
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/log-environment-review.json'));
	assert.equal(hash(read(descriptor.path)), descriptor.sha256);
	const predecessor = JSON.parse(read(descriptor.path));
	assert.equal(Object.keys(predecessor.files).length, 30);
	for (const [path, binding] of Object.entries(predecessor.files)) {
		const current = read(path);
		assert.equal(hash(projectParallelInput(path, current, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([current, Buffer.from('\nunknown drift')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
	}
	for (const [path, expected] of Object.entries(receipt.inputSha256)) {
		assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
	}
	for (const run of receipt.runs) {
		assert.equal(run.exitCode, 0);
		const log = read(run.log);
		assert.equal(hash(log), run.logSha256);
		if (run.testCount !== null) {
			assert.match(log.toString(), run.format === 'vitest'
				? new RegExp(`Tests\\s+${run.testCount} passed`)
				: new RegExp(`(?:# tests|ℹ tests) ${run.testCount}\\b`));
		}
	}
});
