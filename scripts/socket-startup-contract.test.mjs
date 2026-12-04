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
const record = JSON.parse(read('docs/superpowers/compatibility/runtime-lifecycle/socket/predecessor.json'));
test('socket chmod correction preserves the exact historical HTTP input and rejects unrelated drift', () => {
	assert.equal(Object.keys(record.files).length, 1);
	for (const [path, binding] of Object.entries(record.files)) {
		const current = read(path);
		assert.equal(sha(projectParallelInput(path, current, binding.currentSha256)), binding.currentSha256);
		assert.equal(sha(projectParallelInput(path, current, binding.previousSha256)), binding.previousSha256);
		for (const drift of [Buffer.concat([current, Buffer.from('\n')]), Buffer.from('unrecorded input')]) {
			assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
		}
	}
});

test('socket replacement descriptor preserves only its exact three recorded changes', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/socket-replacement.json'));
	const bytes = read(descriptor.path);
	assert.equal(sha(bytes), descriptor.sha256);
	const replacement = JSON.parse(bytes);
	assert.equal(replacement.baseRevision, 'c8fa953c1e9934d7e78290d266e81563c3ab099c');
	assert.deepEqual(Object.keys(replacement.files), [
		'packages/backend-next/src/processes/http.ts',
		'packages/backend-next/README.md',
		'docs/superpowers/compatibility/runtime-lifecycle/socket/README.md',
	]);
	for (const [path, binding] of Object.entries(replacement.files)) {
		const current = read(path);
		assert.equal(sha(projectParallelInput(path, current, binding.currentSha256)), binding.currentSha256);
		assert.equal(sha(projectParallelInput(path, current, binding.previousSha256)), binding.previousSha256);
		for (const drift of [Buffer.concat([current, Buffer.from('\n')]), Buffer.from('unrecorded input')]) {
			assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
			assert.equal(projectParallelInput(path, drift, binding.currentSha256), drift);
		}
	}
});
