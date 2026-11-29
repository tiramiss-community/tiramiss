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
const directory = 'docs/superpowers/compatibility/public-status/';
const proof = JSON.parse(read(directory + 'compatibility-predecessor.json'));

for (const [path, binding] of Object.entries(proof.files)) {
	test(`public status restores exactly its measured predecessor: ${path}`, () => {
		assert.equal(sha(projectParallelInput(path, read(path), binding.currentSha256)), binding.currentSha256);
		assert.equal(sha(projectParallelInput(path, read(path), binding.previousSha256)), binding.previousSha256);
		const drift = Buffer.concat([read(path), Buffer.from('\n')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
	});
}

test('pinned status callback snapshots retain recorded source identities', () => {
	const sources = JSON.parse(read(directory + 'sources.json'));
	assert.equal(sources.pin, '8e07cf085adf7009583d234a208e30436f020e26');
	for (const [name, source] of Object.entries(sources.sources)) {
		assert.equal(sha(read(`packages/backend-next/test/fixtures/public-status/${name}.ts.txt`)), source.sha256);
	}
});

test('public-status receipt preserves its actual inputs and does not claim MIME serving completed', () => {
	const receipt = JSON.parse(read(directory + 'current-evidence.json'));
	assert.equal(receipt.upstreamFullServerMeasured, false);
	assert.equal(receipt.issueComplete, false);
	assert.deepEqual(receipt.remainingIssues, [284, 321]);
	assert.deepEqual(receipt.inputsAfter, receipt.inputs);
	for (const [path, expected] of Object.entries(receipt.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), expected)), expected, path);
	}
	for (const run of receipt.runs) {
		assert.equal(run.exitCode, 0);
		let bytes;
		try {
			bytes = readFileSync(run.log);
		} catch (error) {
			if (error.code === 'ENOENT') {
				continue;
			}
			throw error;
		}
		assert.equal(sha(bytes), run.logSha256, run.command);
	}
});
