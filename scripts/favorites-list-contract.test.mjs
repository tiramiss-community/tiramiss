/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { projectParallelInput } from './parallel-inputs.mjs';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
test('favorite endpoint pagination and pack wrapper reproduce pinned Git blobs', () => {
	execFileSync(process.execPath, [new URL('../docs/superpowers/compatibility/favorites-list/source-probe.mjs', import.meta.url).pathname], { stdio: 'pipe' });
});

const predecessor = JSON.parse(readFileSync(new URL('../docs/superpowers/compatibility/favorites-list/predecessor.json', import.meta.url)));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
for (const [path, binding] of Object.entries(predecessor.files)) {
	test(`favorites list preserves only its exact shared predecessor: ${path}`, () => {
		const bytes = readFileSync(new URL('../' + path, import.meta.url));
		assert.equal(digest(projectParallelInput(path, bytes, binding.previousSha256)), binding.previousSha256);
		assert.equal(digest(projectParallelInput(path, bytes, binding.currentSha256)), binding.currentSha256);
		const changed = Buffer.concat([bytes, Buffer.from('unrecorded drift')]);
		assert.deepEqual(projectParallelInput(path, changed, binding.previousSha256), changed);
	});
}
