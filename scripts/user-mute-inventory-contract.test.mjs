/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { projectParallelInput } from './parallel-inputs.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const descriptor = JSON.parse(read('scripts/compatibility-inputs/user-mute-inventory.json'));
const raw = read(descriptor.path);
assert.equal(sha(raw), descriptor.sha256);
const record = JSON.parse(raw);
for (const [path, binding] of Object.entries(record.files)) {
	test(`user mute finite predecessor and unknown drift: ${path}`, () => {
		const actual = read(path);
		assert.equal(sha(projectParallelInput(path, actual, binding.currentSha256)), binding.currentSha256);
		assert.equal(sha(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256);
		const drift = Buffer.concat([actual, Buffer.from('\nunknown user mute input drift\n')]);
		assert.deepEqual(projectParallelInput(path, drift, binding.previousSha256), drift);
	});
}
