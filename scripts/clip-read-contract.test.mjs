/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

test('clip read fixture matches the pinned upstream endpoint, query and packer files byte for byte', () => {
	const fixtures = 'packages/backend-next/test/fixtures/clip-read/';
	const manifest = JSON.parse(read(fixtures + 'manifest.json'));
	assert.equal(manifest.upstreamCommit, '8e07cf085adf7009583d234a208e30436f020e26');
	for (const { source, fixture, sha256 } of Object.values(manifest.files)) {
		const pinned = execFileSync('git', ['show', `${manifest.upstreamCommit}:${source}`], { cwd: root });
		assert.equal(sha(pinned), sha256, source);
		assert.deepEqual(read(fixtures + fixture), pinned, fixture);
	}
});

test('clip read predecessor restores exact historical shared files', () => {
	const projection = JSON.parse(read('docs/superpowers/compatibility/clip-read/predecessor.json'));
	for (const [path, binding] of Object.entries(projection.files)) {
		const actual = read(path);
		assert.equal(sha(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([actual, Buffer.from('\nclip-read: unknown drift\n')]);
		assert.deepEqual(projectParallelInput(path, drift, binding.previousSha256), drift, path);
	}
});
