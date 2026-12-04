/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const evidence = JSON.parse(read('docs/superpowers/compatibility/announcement-admin-delete/review-followup/evidence.json'));

test('review followup keeps unchanged runtime, measured test bytes and the exact former test snapshot', () => {
	assert.equal(evidence.runtimeChanged, false);
	for (const [path, expected] of Object.entries(evidence.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), expected)), expected, path);
	}
	assert.equal(sha(read(evidence.predecessor)), evidence.predecessorSha256);
	const predecessor = JSON.parse(read(evidence.predecessor));
	for (const [path, binding] of Object.entries(predecessor.files)) {
		assert.equal(sha(projectParallelInput(path, read(path), binding.previousSha256)), binding.previousSha256);
		assert.notEqual(sha(projectParallelInput(path, Buffer.concat([read(path), Buffer.from('DRIFT')]), binding.previousSha256)), binding.previousSha256);
	}
});

test('review followup distinguishes the deliberately broken drain from the passing restored product', () => {
	for (const run of evidence.runs) {
		const log = read(run.log);
		assert.equal(sha(log), run.sha256, run.name);
		assert.equal(run.expectedExitCode, run.name === 'mutation' ? 1 : 0);
		if (run.name === 'mutation') {
			assert.match(log.toString(), /expected 'completed' to be 'still-pending'/);
			assert.match(log.toString(), /1 failed/);
		} else if (run.name === 'integration') {
			assert.match(log.toString(), /93 passed/);
		}
	}
});
