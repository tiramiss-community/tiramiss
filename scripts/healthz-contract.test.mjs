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
const record = JSON.parse(read('docs/superpowers/compatibility/healthz/compatibility-predecessor.json'));

test('healthz preserves only its exact historical inputs without relabeling old measurements', () => {
	assert.equal(record.baseline, '09b3872d9e0d7646cc707eaba56b2febdd936dbe');
	assert.equal(Object.keys(record.files).length, 16);
	for (const [path, binding] of Object.entries(record.files)) {
		const bytes = projectParallelInput(path, read(path), binding.currentSha256);
		assert.equal(sha(bytes), binding.currentSha256, path);
		assert.equal(sha(projectParallelInput(path, bytes, binding.previousSha256)), binding.previousSha256, path);
		for (const drift of [Buffer.concat([bytes, Buffer.from('\n')]), Buffer.from('unrecorded input')]) {
			assert.equal(projectParallelInput(path, drift), drift);
		}
	}
	const unrelated = Buffer.from('unrelated');
	assert.equal(projectParallelInput('unrelated', unrelated), unrelated);
});
