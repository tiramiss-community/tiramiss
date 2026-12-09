/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectParallelInput } from './parallel-inputs.mjs';
const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
test('membership source30 reproduces from fixed upstream source and frozen corpus', () => {
	execFileSync(process.execPath, ['docs/superpowers/compatibility/clip-membership/source-probe.mjs', '--check'], { cwd: root, stdio: 'pipe' });
});
test('membership additions restore exact historical shared inputs and reject unknown drift', () => {
	for (const name of ['predecessor', 'inventory-predecessor']) {
		const path = `docs/superpowers/compatibility/clip-membership/${name}.json`;
		if (!existsSync(new URL(path, root))) {
			continue;
		}
		const predecessor = JSON.parse(read(path));
		for (const [file, binding] of Object.entries(predecessor.files)) {
			const actual = read(file);
			assert.equal(sha(projectParallelInput(file, actual, binding.previousSha256)), binding.previousSha256, file);
			const drift = Buffer.concat([actual, Buffer.from('DRIFT')]);
			assert.deepEqual(projectParallelInput(file, drift, binding.previousSha256), drift, file);
		}
	}
});
