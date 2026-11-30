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
const directory = new URL('docs/superpowers/compatibility/server-stats/', root);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('serverStats literal source cases bind the pinned source and the full measurement corpus', () => {
	const corpus = readFileSync(new URL('corpus.json', directory));
	const oracle = JSON.parse(readFileSync(new URL('observations.json', directory)));
	assert.equal(oracle.upstreamCommit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(oracle.corpusSha256, hash(corpus));
	assert.equal(oracle.sources.length, 2);
	assert.equal(oracle.cases.length, 7);
	assert.deepEqual(oracle.cases.map(item => item.id), JSON.parse(corpus).cases.map(item => item.id));
	assert.equal(oracle.cases.find(item => item.id === '467-history-202-all').expected.logs[0].count, 200);
});

test('serverStats measured files bind current inputs and preserve only exact predecessor bytes', () => {
	const evidence = JSON.parse(readFileSync(new URL('current-evidence.json', directory)));
	for (const [path, expected] of Object.entries(evidence.inputSha256)) {
		assert.equal(hash(projectParallelInput(path, readFileSync(new URL(path, root)), expected)), expected, path);
	}
	const previous = JSON.parse(readFileSync(new URL('compatibility-predecessor.json', directory)));
	for (const [path, binding] of Object.entries(previous.files)) {
		const current = readFileSync(new URL(path, root));
		assert.equal(hash(projectParallelInput(path, current, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([current, Buffer.from('\n')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift, path);
	}
});

test('serverStats follow-up keeps earlier measurement receipts byte-identical', () => {
	let evidence = JSON.parse(readFileSync(new URL('current-evidence.json', directory)));
	const seen = new Set();
	while (evidence.previousEvidence) {
		const { path, sha256 } = evidence.previousEvidence;
		assert.equal(seen.has(path), false, 'receipt history must not cycle');
		seen.add(path);
		const bytes = readFileSync(new URL(path, root));
		assert.equal(hash(bytes), sha256, path);
		evidence = JSON.parse(bytes);
	}
	assert.equal(seen.size, 2);
});
