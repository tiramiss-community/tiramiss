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
const hash = value => createHash('sha256').update(value).digest('hex');
const directory = 'docs/superpowers/compatibility/reversi-setup/';

test('setup fixtures and shared engine bind the pinned upstream bytes', () => {
	const fixture = 'packages/backend-next/test/fixtures/reversi-setup/';
	const manifest = JSON.parse(read(fixture + 'manifest.json'));
	assert.equal(manifest.upstreamCommit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(hash(read(fixture + 'channel.ts.txt')), manifest.channel.sha256);
	assert.equal(hash(read(fixture + manifest.serviceFixture)), manifest.serviceSha256);
	assert.equal(hash(read(fixture + manifest.packerFixture)), manifest.packerSha256);
	for (const [path, expected] of Object.entries(manifest.engineSha256)) {
		assert.equal(hash(read(path)), expected, path);
	}
});

test('setup measurement binds exact inputs and preserves historical predecessor bytes', () => {
	const evidence = JSON.parse(read(directory + 'current-evidence.json'));
	for (const [path, expected] of Object.entries(evidence.inputSha256)) {
		assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
	}
	const predecessor = JSON.parse(read(directory + 'predecessor.json'));
	for (const [path, binding] of Object.entries(predecessor.files)) {
		const current = read(path);
		assert.equal(hash(projectParallelInput(path, current, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([current, Buffer.from('\n')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift, path);
	}
});
