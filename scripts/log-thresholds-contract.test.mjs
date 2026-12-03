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
const root = 'docs/superpowers/compatibility/log-thresholds/';

test('logging threshold comparison retains exact pinned source and scoped runtime measurements', () => {
	const manifest = JSON.parse(read('packages/backend-next/test/fixtures/log-thresholds/manifest.json'));
	assert.equal(manifest.upstreamRevision, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(manifest.path, 'packages/backend/src/logging/LogManager.ts');
	assert.equal(hash(read('packages/backend-next/test/fixtures/log-thresholds/LogManager.ts.txt')), manifest.sha256);
	const receipt = JSON.parse(read(root + 'verification.json'));
	assert.equal(receipt.issueComplete, false);
	assert.equal(receipt.upstreamFullServerMeasured, false);
	assert.equal(receipt.domainCoverage, 'backend-next existing process-role logger names only');
	for (const [path, expected] of Object.entries(receipt.inputSha256)) {
		assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
	}
	assert.deepEqual(receipt.runs.filter(run => run.testCount !== null).map(run => run.testCount), [313, 6]);
	for (const run of receipt.runs) {
		assert.equal(run.exitCode, 0);
		const log = read(run.log);
		assert.equal(hash(log), run.logSha256);
		if (run.testCount !== null) {
			assert.match(log.toString(), new RegExp(`Tests\\s+${run.testCount} passed`));
		}
	}
});

test('only exact threshold changes restore measured historical inputs and reject later drift', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/log-thresholds.json'));
	const bytes = read(root + 'predecessor.json');
	assert.equal(hash(bytes), descriptor.sha256);
	const predecessor = JSON.parse(bytes);
	assert.equal(predecessor.baseline, 'e31917bb57');
	assert.equal(Object.keys(predecessor.files).length, 9);
	for (const [path, binding] of Object.entries(predecessor.files)) {
		const actual = read(path);
		assert.equal(hash(projectParallelInput(path, actual, binding.currentSha256)), binding.currentSha256, path);
		assert.equal(hash(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([actual, Buffer.from('\nunknown change')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift, path);
	}
});
