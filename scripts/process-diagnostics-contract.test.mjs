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

const root = 'docs/superpowers/compatibility/process-diagnostics/';
const read = path => readFileSync(new URL('../' + path, import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('fixed process-error handler reproduces the captured registration and diagnostics', () => {
	const output = execFileSync(process.execPath, [root + 'reference-process-errors.cjs', '--fixtures'], { cwd: new URL('../', import.meta.url) });
	assert.deepEqual(output, read(root + 'source-observations.json'));
	const observation = JSON.parse(output);
	assert.equal(observation.commit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(hash(read(root + 'source/process-error-handler.ts.txt')), observation.source.sha256);
	assert.equal(observation.cases.length, 4);
	assert.equal(hash(read('docs/superpowers/compatibility/logging-values/source/LogNormalizer.ts.txt')), observation.normalizerSource.sha256);
	assert.equal(observation.redaction.length, 120);
});

test('only the exact process handler entrypoint changes restore historical inputs', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/process-diagnostics.json'));
	assert.equal(hash(read(descriptor.path)), descriptor.sha256);
	const predecessor = JSON.parse(read(descriptor.path));
	assert.deepEqual(Object.keys(predecessor.files), ['packages/backend-next/src/entrypoints/run-child.ts', 'packages/backend-next/src/entrypoints/supervisor.ts']);
	for (const [path, binding] of Object.entries(predecessor.files)) {
		const actual = read(path);
		assert.equal(hash(projectParallelInput(path, actual, binding.currentSha256)), binding.currentSha256);
		assert.equal(hash(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256);
		const drift = Buffer.concat([actual, Buffer.from('\nunknown drift')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
	}
});

test('scoped runtime measurement keeps input hashes and successful runs', () => {
	const receipt = JSON.parse(read(root + 'verification.json'));
	assert.equal(receipt.issueComplete, false);
	assert.equal(receipt.upstreamFullServerMeasured, false);
	assert.equal(receipt.productReleaseApproved, false);
	for (const [path, expected] of Object.entries(receipt.inputSha256)) {
		assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
	}
	for (const path of ['packages/backend-next/src/platform/logger.ts', 'packages/backend-next/src/platform/log-values.ts', 'packages/backend-next/src/processes/supervisor.ts']) {
		assert.ok(receipt.inputSha256[path], path);
		const drift = Buffer.concat([read(path), Buffer.from('\nunknown drift')]);
		assert.equal(projectParallelInput(path, drift, receipt.inputSha256[path]), drift, path);
	}
	for (const run of receipt.runs) {
		assert.equal(run.exitCode, 0);
		const log = read(run.log);
		assert.equal(hash(log), run.logSha256);
		if (run.testCount != null) {
			assert.match(log.toString(), new RegExp(`Tests\\s+${run.testCount} passed`));
		}
	}
});

test('review follow-up seals the prior measurement and only accepts its exact input transitions', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/process-diagnostics-review.json'));
	assert.equal(hash(read(descriptor.path)), descriptor.sha256);
	const revision = JSON.parse(read(descriptor.path));
	for (const [path, binding] of Object.entries(revision.files)) {
		const actual = read(path);
		assert.equal(hash(projectParallelInput(path, actual, binding.currentSha256)), binding.currentSha256, path);
		assert.equal(hash(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([actual, Buffer.from('\nunknown drift')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift, path);
	}
	const current = JSON.parse(read(root + 'verification.json'));
	assert.equal(hash(read(current.previousVerification.path)), current.previousVerification.sha256);
	const previous = JSON.parse(read(current.previousVerification.path));
	for (const [path, expected] of Object.entries(previous.inputSha256)) {
		assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
	}
	for (const run of previous.runs) {
		assert.equal(hash(read(run.log)), run.logSha256);
	}
});
