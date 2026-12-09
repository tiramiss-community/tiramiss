/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectParallelInput } from './parallel-inputs.mjs';
const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
test('clip source observations reproduce from pinned source methods and input bytes', () => {
	execFileSync(process.execPath, ['docs/superpowers/compatibility/clip-management/source-probe.mjs', '--check'], { cwd: root, stdio: 'pipe' });
});
test('clip shared-input predecessor restores historical bytes and rejects unknown drift', () => {
	const parallel = JSON.parse(read('docs/superpowers/compatibility/clip-management/parallel-predecessor.json'));
	for (const name of ['parallel-predecessor', 'predecessor', 'review-predecessor', 'inventory-predecessor', 'web-predecessor', 'web-inventory-predecessor']) {
		const predecessor = JSON.parse(read(`docs/superpowers/compatibility/clip-management/${name}.json`));
		for (const [path, binding] of Object.entries(predecessor.files)) {
			const actual = read(path);
			// Recover this PR's measured bytes before replaying its successive review edits.
			const component = parallel.files[path];
			const bytes = component ? projectParallelInput(path, actual, component.currentSha256) : actual;
			if (component) {
				assert.equal(sha(bytes), component.currentSha256, path);
			}
			assert.equal(sha(projectParallelInput(path, bytes, binding.previousSha256)), binding.previousSha256, path);
			const drift = Buffer.concat([actual, Buffer.from('DRIFT')]);
			assert.deepEqual(projectParallelInput(path, drift, binding.previousSha256), drift, path);
		}
	}
});
