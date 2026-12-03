/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';
const root = new URL('../', import.meta.url);
const directory = 'docs/superpowers/compatibility/reversi-matchmaking/';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const read = path => readFileSync(new URL(path, root));

test('matchmaking source fixtures bind the fixed upstream files', () => {
	const fixtureDirectory = 'packages/backend-next/test/fixtures/reversi-matchmaking/';
	const manifest = JSON.parse(read(fixtureDirectory + 'manifest.json'));
	assert.equal(manifest.upstreamCommit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.deepEqual(Object.keys(manifest.files).sort(), ['cancel-match', 'channel', 'invitations', 'match', 'packer', 'service']);
	for (const [name, binding] of Object.entries(manifest.files)) {
		assert.equal(hash(read(fixtureDirectory + name + '.ts.txt')), binding.sha256, binding.path);
	}
});

test('matchmaking evidence binds measured inputs and exact predecessor projections', () => {
	for (const name of ['current-evidence.json', 'history/r1-current-evidence.json']) {
		const evidence = JSON.parse(read(directory + name));
		for (const [path, expected] of Object.entries(evidence.inputSha256)) {
			assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
		}
	}
	const predecessor = JSON.parse(read(directory + 'predecessor.json'));
	for (const [path, binding] of Object.entries(predecessor.files)) {
		const bytes = read(path);
		assert.equal(hash(projectParallelInput(path, bytes, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([bytes, Buffer.from('\n')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift, path);
	}
});
