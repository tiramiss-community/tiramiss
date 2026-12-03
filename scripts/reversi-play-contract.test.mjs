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
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const directory = 'docs/superpowers/compatibility/reversi-play/';

test('play/end uses the pinned surrender source and measured inputs', () => {
	const fixture = 'packages/backend-next/test/fixtures/reversi-setup/';
	const manifest = JSON.parse(read(fixture + 'manifest.json'));
	assert.equal(manifest.upstreamCommit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(hash(read(fixture + 'surrender.ts.txt')), manifest.surrender.sha256);
	const evidence = JSON.parse(read(directory + 'current-evidence.json'));
	for (const [path, expected] of Object.entries(evidence.inputSha256)) {
		assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
	}
});

test('play/end preserves exact historical shared inputs and rejects unrelated drift', () => {
	const record = JSON.parse(read(directory + 'predecessor.json'));
	for (const [path, binding] of Object.entries(record.files)) {
		const current = read(path);
		assert.equal(hash(projectParallelInput(path, current, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([current, Buffer.from('\n')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift, path);
	}
});
