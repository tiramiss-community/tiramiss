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
const hash = value => createHash('sha256').update(value).digest('hex');
const root = 'docs/superpowers/compatibility/log-environment/';

test('environment logging retains pinned env source and scoped successful measurements', () => {
	const manifest = JSON.parse(read('packages/backend-next/test/fixtures/log-environment/manifest.json'));
	assert.equal(manifest.upstreamRevision, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(manifest.path, 'packages/backend/src/env.ts');
	assert.equal(hash(read('packages/backend-next/test/fixtures/log-environment/env.ts.txt')), manifest.sha256);
	const receipt = JSON.parse(read(root + 'verification.json'));
	assert.equal(receipt.issueComplete, false);
	assert.equal(receipt.upstreamFullServerMeasured, false);
	assert.equal(receipt.productReleaseApproved, false);
	for (const [path, expected] of Object.entries(receipt.inputSha256)) {
		assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
	}
	assert.ok(receipt.runs.some(run => run.name === 'process' && run.testCount === 23));
	for (const run of receipt.runs) {
		assert.equal(run.exitCode, 0);
		const log = read(run.log);
		assert.equal(hash(log), run.logSha256);
		if (run.testCount !== null) {
			assert.match(log.toString(), new RegExp(`Tests\\s+${run.testCount} passed`));
		}
	}
});

test('only exact environment changes restore historical inputs; unknown drift is rejected', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/log-environment.json'));
	assert.equal(hash(read(descriptor.path)), descriptor.sha256);
	const record = JSON.parse(read(descriptor.path));
	assert.equal(record.baseline, '6a8fba2ff88d5d6c90109568f177d6db4a5aeec4');
	for (const [path, binding] of Object.entries(record.files)) {
		const actual = read(path);
		assert.equal(hash(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([actual, Buffer.from('\nunknown change')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
	}
});
