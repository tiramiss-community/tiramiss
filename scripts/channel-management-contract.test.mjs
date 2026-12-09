/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { projectParallelInput } from './parallel-inputs.mjs';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
test('channel source observations reproduce pinned endpoint and packer methods', () => {
	execFileSync(process.execPath, ['docs/superpowers/compatibility/channel-management/source-probe.mjs', '--check'], { cwd: new URL('../', import.meta.url), stdio: 'pipe' });
});

const root = new URL('../', import.meta.url);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const record = JSON.parse(readFileSync(new URL('docs/superpowers/compatibility/channel-management/shared-predecessor.json', root)));
for (const [path, binding] of Object.entries(record.files)) {
 test(`channel shared predecessor preserves exact historical bytes and rejects drift: ${path}`, () => {
  const current = readFileSync(new URL(path, root));
  assert.equal(hash(projectParallelInput(path, current, binding.currentSha256)), binding.currentSha256);
  assert.equal(hash(projectParallelInput(path, current, binding.previousSha256)), binding.previousSha256);
  const changed = Buffer.concat([current, Buffer.from('DRIFT')]);
  assert.deepEqual(projectParallelInput(path, changed, binding.previousSha256), changed);
  assert.equal(hash(projectParallelInput(path, current, binding.previousSha256)), binding.previousSha256);
 });
}
