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
const receipt = JSON.parse(read(directory + 'results.json'));

test('user feeds retain the fixed sources and successful current PostgreSQL/HTTP inputs', () => {
	assert.equal(receipt.upstreamRevision, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(receipt.upstreamFullServerMeasured, false);
	assert.equal(receipt.noInputDrift, true);
	for (const [path, expected] of Object.entries(receipt.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), expected)), expected, path);
	}
	const fixture = 'packages/backend-next/test/fixtures/user-feeds/';
	assert.equal(sha(read(fixture + 'manifest.json')), '3214029823a4cd9f0c95b28525ff64c5e372c482c5d48bf58ce88b7e2b3fe145');
	const manifest = JSON.parse(read(fixture + 'manifest.json'));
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

for (const [path, binding] of Object.entries({ ...predecessor.files, ...inventory.files })) {
	test(`only the measured feed additions restore their exact predecessor: ${path}`, () => {
		const actual = read(path);
		assert.equal(sha(projectParallelInput(path, actual, binding.currentSha256)), binding.currentSha256);
		assert.equal(sha(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256);
		const drifted = Buffer.concat([actual, Buffer.from('\nunknown drift\n')]);
		assert.equal(projectParallelInput(path, drifted, binding.previousSha256), drifted);
	});
}
