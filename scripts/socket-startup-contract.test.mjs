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
		assert.equal(sha(current), binding.currentSha256);
		assert.equal(sha(projectParallelInput(path, current, binding.previousSha256)), binding.previousSha256);
		for (const drift of [Buffer.concat([current, Buffer.from('\n')]), Buffer.from('unrecorded input')]) {
			assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
		}
	}
});
