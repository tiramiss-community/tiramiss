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
const directory = new URL('docs/superpowers/compatibility/reversi-read/', root);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
test('Reversi observations bind the exact corpus and fixed-source coverage', () => {
	const corpusBytes = readFileSync(new URL('corpus.json', directory));
	const corpus = JSON.parse(corpusBytes);
	const source = JSON.parse(readFileSync(new URL('observations.json', directory)));
	assert.equal(source.upstreamCommit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(source.corpusSha256, hash(corpusBytes));
	assert.deepEqual(source.cases.map(row => row.id), corpus.cases.map(row => row.id));
	assert.equal(source.cases.length, 33);
	assert.equal(source.manifest.length, 8);
	assert.deepEqual(source.emojiCases[0].result, { party: 'https://remote.test/party.png', 'star@elsewhere.test': 'https://elsewhere.test/public.png', empty: '' });
	assert.equal(source.cases.find(row => row.id === 'missing-verify').error.code, 'INTERNAL_ERROR');
	assert.deepEqual(source.cases.find(row => row.id === 'crc-match').result, { desynced: false });
});
test('Reversi measured slice inputs remain unchanged', () => {
	const evidence = JSON.parse(readFileSync(new URL('current-evidence.json', directory)));
	for (const [path, sha256] of Object.entries(evidence.inputSha256)) {
		const bytes = readFileSync(new URL(path, root));
		assert.equal(hash(projectParallelInput(path, bytes, sha256)), sha256, path);
		if (path === 'packages/backend-next/src/http/api-endpoint.ts') {
			const drift = Buffer.concat([bytes, Buffer.from('unrecorded drift')]);
			assert.equal(projectParallelInput(path, drift, sha256), drift);
		}
	}
});

test('shared Reversi and advertisement inputs preserve measured predecessors and reject unrelated changes', () => {
	const record = JSON.parse(readFileSync(new URL('ad-reversi-predecessor.json', directory)));
	for (const [path, binding] of Object.entries(record.files)) {
		const current = readFileSync(new URL(path, root));
		for (const expected of [binding.currentSha256, binding.previousSha256]) {
			assert.equal(hash(projectParallelInput(path, current, expected)), expected, path);
		}
		const drift = Buffer.concat([current, Buffer.from('\n')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift, path);
	}
});
