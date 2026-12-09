/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const directory = 'docs/superpowers/compatibility/stream/collections/';

test('collection comparison retains the measured runtime, fixtures and test inputs', () => {
	const evidence = JSON.parse(read(directory + 'comparison-evidence.json'));
	assert.equal(evidence.upstream, '8e07cf085adf7009583d234a208e30436f020e26');
	for (const [path, digest] of Object.entries(evidence.inputSha256)) {
		assert.equal(sha(projectParallelInput(path, read(path), digest)), digest, path);
	}
});

test('collection comparison inventory edits restore their predecessor and reject unrelated drift', () => {
	const predecessor = JSON.parse(read(directory + 'comparison-predecessor.json'));
	for (const [path, binding] of Object.entries(predecessor.files)) {
		const bytes = read(path);
		assert.equal(sha(projectParallelInput(path, bytes, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([bytes, Buffer.from('DRIFT')]);
		assert.deepEqual(projectParallelInput(path, drift, binding.previousSha256), drift, path);
	}
});
