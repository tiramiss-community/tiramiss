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
const directory = new URL('docs/superpowers/compatibility/stats-channels/', root);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('joint stats corpus binds literal pinned source, both histories and all actor lifecycles', () => {
	const bytes = readFileSync(new URL('corpus.json', directory));
	const corpus = JSON.parse(bytes);
	const oracle = JSON.parse(readFileSync(new URL('observations.json', directory)));
	assert.equal(oracle.upstreamCommit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(oracle.corpusSha256, hash(bytes));
	assert.equal(oracle.sources.length, 5);
	assert.deepEqual(oracle.intervals, [2000, 10000]);
	assert.deepEqual(oracle.sources.filter(source => source.intervalMs).map(source => source.intervalMs), oracle.intervals);
	assert.equal(oracle.producer.serverStats.samples.count, 1006);
	assert.equal(oracle.producer.queueStats.samples.count, 202);
	for (const name of ['serverStats', 'queueStats']) {
		assert.equal(oracle.producer[name].requests.length, corpus.requests.length);
		assert.equal(oracle.producer[name].requests[0][0].history.count, 200);
		assert.equal(oracle.producer[name].unknownMessages, 0);
	}
	assert.deepEqual(oracle.lifecycle.map(record => record.actor), corpus.actors);
});

test('joint stats measurements bind exact runtime, test and source inputs', () => {
	const evidence = JSON.parse(readFileSync(new URL('current-evidence.json', directory)));
	for (const [path, expected] of Object.entries(evidence.inputSha256)) {
		assert.equal(hash(projectParallelInput(path, readFileSync(new URL(path, root)), expected)), expected, path);
	}
});

test('joint stats follow-up preserves historical receipts and the previous source oracle byte-for-byte', () => {
	let evidence = JSON.parse(readFileSync(new URL('current-evidence.json', directory)));
	const previousOracle = evidence.previousOracle;
	const previousBytes = readFileSync(new URL(previousOracle.path, root));
	assert.equal(hash(previousBytes), previousOracle.sha256);
	const oldOracle = JSON.parse(previousBytes);
	const currentOracle = JSON.parse(readFileSync(new URL('observations.json', directory)));
	assert.deepEqual(currentOracle.producer, oldOracle.producer);
	assert.deepEqual(currentOracle.lifecycle, oldOracle.lifecycle);
	const scopeCorrections = new Set(evidence.historicalScopeCorrections.map(correction => correction.receipt));
	const seen = new Set();
	while (evidence.previousEvidence) {
		const previous = evidence.previousEvidence;
		assert.equal(seen.has(previous.path), false);
		seen.add(previous.path);
		const bytes = readFileSync(new URL(previous.path, root));
		assert.equal(hash(bytes), previous.sha256);
		evidence = JSON.parse(bytes);
	}
	assert.equal(seen.size, 3);
	assert.deepEqual(scopeCorrections, seen);
});
