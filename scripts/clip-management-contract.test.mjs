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
	for (const name of ['predecessor', 'review-predecessor', 'inventory-predecessor', 'web-predecessor', 'web-inventory-predecessor']) {
		const predecessor = JSON.parse(read(`docs/superpowers/compatibility/clip-management/${name}.json`));
		for (const [path, binding] of Object.entries(predecessor.files)) {
			const bytes = read(path);
			assert.equal(sha(projectParallelInput(path, bytes, binding.previousSha256)), binding.previousSha256, path);
			assert.deepEqual(projectParallelInput(path, Buffer.concat([bytes, Buffer.from('DRIFT')]), binding.previousSha256), Buffer.concat([bytes, Buffer.from('DRIFT')]), path);
		}
	}
});
