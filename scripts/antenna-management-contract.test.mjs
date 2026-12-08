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
const directory = 'docs/superpowers/compatibility/antenna-management/';
const predecessor = JSON.parse(read(directory + 'compatibility-predecessor.json'));

test('fixed source observations bind the exact input corpus and bounded upstream revision', () => {
	const corpus = read(directory + 'corpus.json');
	const observations = JSON.parse(read(directory + 'observations.json'));
	assert.equal(observations.upstreamCommit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(observations.corpusSha256, hash(corpus));
	assert.deepEqual(observations.cases.map(row => row.id), JSON.parse(corpus).cases.map(row => row.id));
	assert.equal(observations.manifest.length, 6);
});

for (const [path, binding] of Object.entries(predecessor.files)) {
	test(`antenna additions preserve exact prior evidence without accepting unrelated drift: ${path}`, () => {
		const bytes = read(path);
		assert.equal(hash(projectParallelInput(path, bytes, binding.previousSha256)), binding.previousSha256);
		const drift = Buffer.concat([bytes, Buffer.from('\n')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
		const changed = Buffer.from(bytes.toString().replace('createBackendHttpApp', 'changedBackendHttpApp'));
		assert.equal(projectParallelInput(path, changed, binding.previousSha256), changed);
	});
}
