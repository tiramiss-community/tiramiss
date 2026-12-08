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
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

const compositionPath = 'packages/backend-next/src/composition/http-app.ts';
const cumulative = JSON.parse(read('docs/superpowers/compatibility/http-access-log/combined-predecessor.json'));

function projectAccessInput(path, actual, expected) {
	// The unmerged first-head proof follows the exact access component's own history.
	const component = path === compositionPath
		? projectParallelInput(path, actual, cumulative.files[path].currentSha256)
		: actual;
	return projectParallelInput(path, component, expected);
}

test('access metadata preserves exact historical logger, config and HTTP inputs without accepting unknown drift', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/http-access-log.json'));
	assert.equal(sha(read(descriptor.path)), descriptor.sha256);
	const record = JSON.parse(read(descriptor.path));
	assert.equal(record.baseline, '85aef2b879a6676dfca4f9bb036036814464a232');
	assert.equal(Object.keys(record.files).length, 5);
	for (const [path, binding] of Object.entries(record.files)) {
		const actual = read(path);
		assert.equal(sha(projectAccessInput(path, actual, binding.currentSha256)), binding.currentSha256, path);
		assert.equal(sha(projectAccessInput(path, actual, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([actual, Buffer.from('\nunknown drift')]);
		assert.equal(projectAccessInput(path, drift, binding.previousSha256), drift, path);
	}
});

test('the unmatched-route follow-up preserves its exact first-head inputs and rejects unknown drift', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/http-access-log-review.json'));
	assert.equal(sha(read(descriptor.path)), descriptor.sha256);
	const record = JSON.parse(read(descriptor.path));
	assert.equal(record.baseline, '2423093c186e0a1a819a844d522cd685e723d0e7');
	assert.equal(Object.keys(record.files).length, 4);
	for (const [path, binding] of Object.entries(record.files)) {
		const actual = read(path);
		assert.equal(sha(projectAccessInput(path, actual, binding.currentSha256)), binding.currentSha256, path);
		assert.equal(sha(projectAccessInput(path, actual, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([actual, Buffer.from('\nunknown drift')]);
		assert.equal(projectAccessInput(path, drift, binding.previousSha256), drift, path);
	}
});


test('the cumulative composition transition preserves standalone predecessors and never invents a missing access component', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/http-access-log-combined.json'));
	assert.equal(sha(read(descriptor.path)), descriptor.sha256);
	assert.equal(cumulative.baseline, '85aef2b879a6676dfca4f9bb036036814464a232');
	assert.deepEqual(Object.keys(cumulative.files), [compositionPath]);
	const binding = cumulative.files[compositionPath];
	const actual = read(compositionPath);
	assert.equal(sha(projectParallelInput(compositionPath, actual, binding.currentSha256)), binding.currentSha256);
	const base = projectParallelInput(compositionPath, actual, binding.previousSha256);
	assert.equal(sha(base), binding.previousSha256);
	const first = JSON.parse(read('docs/superpowers/compatibility/http-access-log/predecessor.json')).files[compositionPath];
	const firstBytes = projectAccessInput(compositionPath, actual, first.currentSha256);
	assert.equal(sha(firstBytes), first.currentSha256);
	assert.equal(sha(projectAccessInput(compositionPath, firstBytes, first.currentSha256)), first.currentSha256);
	assert.equal(sha(projectAccessInput(compositionPath, firstBytes, first.previousSha256)), first.previousSha256);
	assert.deepEqual(projectAccessInput(compositionPath, base, first.currentSha256), base);
	for (const bytes of [actual, firstBytes, base]) {
		const drift = Buffer.concat([bytes, Buffer.from('\nunknown byte')]);
		assert.equal(projectAccessInput(compositionPath, drift, first.currentSha256), drift);
	}
});
