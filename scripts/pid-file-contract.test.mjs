/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const record = JSON.parse(readFileSync(new URL('../docs/superpowers/compatibility/runtime-lifecycle/predecessor.json', import.meta.url)));
const hasBaseline = spawnSync('git', ['cat-file', '-e', `${record.baseRevision}^{commit}`], { stdio: 'ignore' }).status === 0;
if (!hasBaseline) {
	assert.equal(execFileSync('git', ['rev-parse', '--is-shallow-repository'], { encoding: 'utf8' }).trim(), 'true', 'missing provenance revision in full checkout');
}

for (const [path, binding] of Object.entries(record.files)) {
	test(`pidFile preserves its exact historical input and rejects later drift: ${path}`, () => {
		const bytes = readFileSync(new URL('../' + path, import.meta.url));
		if (hasBaseline) {
			const baseline = execFileSync('git', ['show', `${record.baseRevision}:${path}`], { maxBuffer: 16 * 1024 * 1024 });
			assert.equal(sha(baseline), binding.previousSha256);
		}
		assert.equal(sha(projectParallelInput(path, bytes, binding.previousSha256)), binding.previousSha256);
		const changed = Buffer.concat([bytes, Buffer.from('\n')]);
		assert.equal(projectParallelInput(path, changed, binding.previousSha256), changed);
	});
}
