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
const directory = 'docs/superpowers/compatibility/user-feeds/';
const predecessor = JSON.parse(read(directory + 'predecessor.json'));
const inventory = JSON.parse(read(directory + 'inventory-predecessor.json'));
const errorHandler = JSON.parse(read(directory + 'error-handler-predecessor.json'));
const inventoryReview = JSON.parse(read(directory + 'review-inventory-predecessor.json'));
const reviewed = JSON.parse(read(directory + 'review-component.json'));
const receipt = JSON.parse(read(directory + 'results.json'));

// Select this reviewed component before traversing its earlier immutable hops;
// independently landed components keep their own exact identities.
function projectInput(path, actual, expected) {
	const latest = reviewed.files[path];
	const current = latest ? projectParallelInput(path, actual, latest.currentSha256) : actual;
	return projectParallelInput(path, current, expected);
}


test('R1 feed measurements retain their fixed inputs and limited historical comparison', () => {
	assert.equal(receipt.upstreamRevision, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(receipt.upstreamFullServerMeasured, false);
	assert.equal(receipt.noInputDrift, true);
	for (const [path, expected] of Object.entries(receipt.inputs)) {
		assert.equal(sha(projectInput(path, read(path), expected)), expected, path);
	}
	const fixture = 'packages/backend-next/test/fixtures/user-feeds/';
	assert.equal(sha(read(fixture + 'manifest-r1.json')), '3214029823a4cd9f0c95b28525ff64c5e372c482c5d48bf58ce88b7e2b3fe145');
	const manifest = JSON.parse(read(fixture + 'manifest-r1.json'));
	assert.equal(manifest.revision, receipt.upstreamRevision);
	for (const [name, entry] of Object.entries(manifest.files)) {
		assert.equal(sha(read(`${fixture}${name}.ts.txt`)), entry.sha256);
	}
	assert.deepEqual(receipt.runs.map(run => [run.name, run.exitCode, run.passed]), [['integration', 0, 71], ['unit', 0, 21]]);
	for (const run of receipt.runs) {
		try {
			const bytes = readFileSync(run.log);
			assert.equal(sha(bytes), run.logSha256);
			assert.ok(bytes.toString().includes(`Tests  ${run.passed} passed (${run.passed})`));
		} catch (error) {
			if (error.code !== 'ENOENT') {
				throw error;
			}
		}
	}
});

test('renewed feed measurements include the real HTML error boundary and page-wide attachment read', () => {
	const current = JSON.parse(read(directory + 'error-handler-results.json'));
	assert.equal(current.upstreamRevision, receipt.upstreamRevision);
	assert.equal(current.upstreamFullServerMeasured, false);
	assert.equal(current.noInputDrift, true);
	assert.deepEqual(current.inputsAfter, current.inputs);
	for (const [path, expected] of Object.entries(current.inputs)) {
		assert.equal(sha(projectInput(path, read(path), expected)), expected, path);
	}
	const fixture = 'packages/backend-next/test/fixtures/user-feeds/';
	assert.equal(sha(read(fixture + 'manifest.json')), 'a0b75e3da2d6a38487757d3e67a7dd1fd68ad2d9190b90625fae3182a0452500');
	const manifest = JSON.parse(read(fixture + 'manifest.json'));
	for (const [name, entry] of Object.entries(manifest.files)) {
		assert.equal(sha(read(`${fixture}${name}.ts.txt`)), entry.sha256);
	}
	assert.deepEqual(current.runs.map(run => [run.name, run.exitCode, run.passed]), [['integration', 0, 72], ['unit', 0, 25]]);
	for (const run of current.runs) {
		try {
			const bytes = readFileSync(run.log);
			assert.equal(sha(bytes), run.logSha256);
			assert.ok(bytes.toString().includes(`Tests  ${run.passed} passed (${run.passed})`));
		} catch (error) {
			if (error.code !== 'ENOENT') {
				throw error;
			}
		}
	}
});

for (const record of [predecessor, inventory, errorHandler, inventoryReview, reviewed]) {
	for (const [path, binding] of Object.entries(record.files)) {
		test(`${record.scope} restores its exact predecessor: ${path}`, () => {
			const actual = read(path);
			assert.equal(sha(projectInput(path, actual, binding.currentSha256)), binding.currentSha256);
			assert.equal(sha(projectInput(path, actual, binding.previousSha256)), binding.previousSha256);
			const drifted = Buffer.concat([actual, Buffer.from('\nunknown drift\n')]);
			assert.equal(projectInput(path, drifted, binding.previousSha256), drifted);
		});
	}
}
