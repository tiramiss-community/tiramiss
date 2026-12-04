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

const root = 'docs/superpowers/compatibility/logging-values/';
const read = path => readFileSync(new URL('../' + path, import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('fixed normalizer source reproduces all captured cases', () => {
	const output = execFileSync(process.execPath, [root + 'reference-values.cjs', '--fixtures'], { cwd: new URL('../', import.meta.url) });
	assert.deepEqual(output, read(root + 'source-observations.json'));
	const observation = JSON.parse(output);
	assert.equal(observation.commit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(observation.cases.length, 10);
	assert.equal(hash(read(root + 'source/LogNormalizer.ts.txt')), observation.source.sha256);
});

test('logging values retain immutable runtime inputs and successful scoped measurements', () => {
	const receipt = JSON.parse(read(root + 'verification.json'));
	assert.equal(receipt.issueComplete, false);
	assert.equal(receipt.upstreamFullServerMeasured, false);
	assert.equal(receipt.productReleaseApproved, false);
	for (const [path, expected] of Object.entries(receipt.inputSha256)) {
		const actual = read(path);
		const measured = path.startsWith('packages/backend-next/') ? projectParallelInput(path, actual, expected) : actual;
		assert.equal(hash(measured), expected, path);
	}
	for (const run of receipt.runs) {
		assert.equal(run.exitCode, 0);
		const log = read(run.log);
		assert.equal(hash(log), run.logSha256);
		if (run.testCount != null) assert.match(log.toString(), new RegExp(`Tests\\s+${run.testCount} passed`));
	}
	assert.equal(receipt.baselineFailure.failedSuites, 38);
	assert.equal(hash(read(receipt.baselineFailure.log)), receipt.baselineFailure.logSha256);
	assert.equal(hash(read(receipt.resolvedRegression.log)), receipt.resolvedRegression.logSha256);
	assert.equal(hash(read(receipt.resolvedReviewRegression.log)), receipt.resolvedReviewRegression.logSha256);
});

test('only the exact ordinary logger change restores historical evidence inputs', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/logging-values.json'));
	assert.equal(hash(read(descriptor.path)), descriptor.sha256);
	const record = JSON.parse(read(descriptor.path));
	assert.equal(record.baseline, 'e49ae62f78');
	assert.deepEqual(Object.keys(record.files), ['packages/backend-next/src/platform/logger.ts']);
	for (const [path, binding] of Object.entries(record.files)) {
		const actual = read(path);
		assert.equal(hash(projectParallelInput(path, actual, binding.currentSha256)), binding.currentSha256);
		assert.equal(hash(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256);
		const drift = Buffer.concat([actual, Buffer.from('\nunknown drift')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
	}
});

test('oversized-key follow-up preserves the exact R1 measurement and only known source transitions', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/logging-values-r2.json'));
	assert.equal(hash(read(descriptor.path)), descriptor.sha256);
	const revision = JSON.parse(read(descriptor.path));
	assert.equal(revision.baseline, '5ba5fee0fe7eec7b657630b08d6612fe8dad9330');
	assert.deepEqual(Object.keys(revision.files), ['packages/backend-next/src/platform/log-values.ts', 'packages/backend-next/test/unit/logging-values.test.ts']);
	for (const [path, binding] of Object.entries(revision.files)) {
		const actual = read(path);
		assert.equal(hash(projectParallelInput(path, actual, binding.currentSha256)), binding.currentSha256);
		assert.equal(hash(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256);
		const drift = Buffer.concat([actual, Buffer.from('\nunknown drift')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
	}
	const current = JSON.parse(read(root + 'verification.json'));
	let reference = current.previousVerification;
	while (reference) {
		assert.equal(hash(read(reference.path)), reference.sha256);
		const previous = JSON.parse(read(reference.path));
		for (const [path, expected] of Object.entries(previous.inputSha256)) {
			const actual = read(path);
			assert.equal(hash(path.startsWith('packages/backend-next/') ? projectParallelInput(path, actual, expected) : actual), expected, path);
		}
		for (const run of previous.runs) assert.equal(hash(read(run.log)), run.logSha256);
		reference = previous.previousVerification;
	}
});

test('undefined-budget and bounded key selection follow only their exact measured predecessors', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/logging-values-r3.json'));
	assert.equal(hash(read(descriptor.path)), descriptor.sha256);
	const revision = JSON.parse(read(descriptor.path));
	assert.equal(revision.baseline, 'ce7f1abb4b90fdb4fe7a0654dac108eca477956d');
	assert.deepEqual(Object.keys(revision.files), ['packages/backend-next/src/platform/log-values.ts', 'packages/backend-next/test/unit/logging-values.test.ts', 'packages/backend-next/test/processes/logging-values.test.ts']);
	for (const [path, binding] of Object.entries(revision.files)) {
		const actual = read(path);
		assert.equal(hash(projectParallelInput(path, actual, binding.currentSha256)), binding.currentSha256);
		assert.equal(hash(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256);
		const drift = Buffer.concat([actual, Buffer.from('\nunknown drift')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
	}
});

test('final trim and bigint follow-up retains the R3 measurements through exact source transitions', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/logging-values-r4.json'));
	assert.equal(hash(read(descriptor.path)), descriptor.sha256);
	const revision = JSON.parse(read(descriptor.path));
	assert.equal(revision.baseline, '1c7c4e08895b1aff16028b58deed74dab270e471');
	assert.deepEqual(Object.keys(revision.files), ['packages/backend-next/src/platform/log-values.ts', 'packages/backend-next/test/unit/logging-values.test.ts']);
	for (const [path, binding] of Object.entries(revision.files)) {
		const actual = read(path);
		assert.equal(hash(projectParallelInput(path, actual, binding.currentSha256)), binding.currentSha256);
		assert.equal(hash(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256);
		const drift = Buffer.concat([actual, Buffer.from('\nunknown drift')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
	}
});

test('nested diagnostic fix retains historical depth measurements through exact transitions', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/logging-values-diagnostics.json'));
	assert.equal(hash(read(descriptor.path)), descriptor.sha256);
	const revision = JSON.parse(read(descriptor.path));
	assert.equal(revision.baseline, '627dc1b43aba926a3e2a076d384088b87a20cf63');
	assert.deepEqual(Object.keys(revision.files), ['packages/backend-next/src/platform/log-values.ts', 'packages/backend-next/test/unit/logging-values.test.ts']);
	for (const [path, binding] of Object.entries(revision.files)) {
		const actual = read(path);
		assert.equal(hash(projectParallelInput(path, actual, binding.currentSha256)), binding.currentSha256);
		assert.equal(hash(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256);
		const drift = Buffer.concat([actual, Buffer.from('\nunknown drift')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
	}
});
