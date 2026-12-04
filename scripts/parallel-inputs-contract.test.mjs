/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput, projectRecordedChanges } from './parallel-inputs.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const original = 'a猫cdef';
const changes = [
	{ current: 'a猫AAcdef', offset: 4, previous: '', insert: 'AA' },
	{ current: 'a猫def', offset: 4, previous: 'c', insert: '' },
	{ current: 'a猫cde猫', offset: 7, previous: 'f', insert: '猫' },
];
const records = changes.map(({ current, ...patch }) => ({
	previousSha256: sha(original), currentSha256: sha(current), patches: [patch],
}));

test('independently measured transitions reconstruct the common input and each included component', () => {
	const actual = Buffer.from('a猫AAde猫');
	assert.equal(projectRecordedChanges(records, actual).toString(), original);
	for (const { current } of changes) {
		assert.equal(projectRecordedChanges(records, actual, sha(current)).toString(), current);
	}
	const partial = Buffer.from('a猫AAcde猫');
	assert.equal(projectRecordedChanges(records, partial).toString(), original);
	assert.equal(projectRecordedChanges(records, partial, sha(changes[1].current)), partial);
});

test('unrecorded changes remain visible on individual and combined results', () => {
	for (const text of ['a猫AAcdeg', 'a猫AAde犬', 'a猫AAde猫!', 'a犬AAde猫']) {
		const actual = Buffer.from(text);
		assert.equal(projectRecordedChanges(records, actual), actual);
	}
});

test('historical readers retain the text representation for UTF-8 inputs', () => {
	assert.equal(projectRecordedChanges(records, 'a猫AAde猫'), original);
	assert.equal(projectRecordedChanges(records, 'a猫AAde猫', sha(changes[0].current)), changes[0].current);
	assert.equal(projectRecordedChanges(records, 'a猫AAdeg'), 'a猫AAdeg');
});

test('a recorded shortcut across merge bases preserves the intermediate measured input', () => {
	const step = (previous, insert) => ({
		previousSha256: sha(previous),
		currentSha256: sha(previous + insert),
		patches: [{ offset: Buffer.byteLength(previous), previous: '', insert }],
	});
	const history = [step('a', 'bc'), step('ab', 'c'), step('a', 'b')];
	for (const ordered of [history, [...history].reverse()]) {
		assert.equal(projectRecordedChanges(ordered, 'abc', sha('ab')), 'ab');
		assert.equal(projectRecordedChanges(ordered, 'abc', sha('a')), 'a');
		assert.equal(projectRecordedChanges(ordered, 'abXc', sha('ab')), 'abXc');
		assert.equal(projectRecordedChanges(ordered, 'abc', sha('aX')), 'abc');
	}
});

test('repeated repository projections isolate returned buffers and still hash changed input bytes', () => {
	const path = 'pnpm-lock.yaml';
	const actual = readFileSync(new URL('../' + path, import.meta.url));
	const first = projectParallelInput(path, actual);
	assert.notEqual(first, actual, 'the recorded lock changes project to their predecessor');
	const expected = Buffer.from(first);
	first.fill(0);
	assert.deepEqual(projectParallelInput(path, actual), expected);
	const next = projectParallelInput(path, actual);
	next.fill(0);
	assert.deepEqual(projectParallelInput(path, actual.toString()), expected.toString());
	assert.deepEqual(projectParallelInput(path, actual, sha(expected)), expected);
	assert.equal(projectParallelInput(path, actual, sha(actual)), actual, 'the requested identity is part of the projection');
	assert.equal(projectParallelInput(path, actual, '0'.repeat(64)), actual, 'unknown requested identities remain visible');
	const changed = Buffer.from(actual);
	changed[0] ^= 1;
	assert.equal(projectParallelInput(path, changed), changed, 'unrecorded bytes remain visible after a warm projection');
	actual[0] ^= 1;
	assert.equal(projectParallelInput(path, actual), actual, 'a reused input buffer is hashed again');
	assert.equal(projectParallelInput(path, actual, sha(expected)), actual);
});
