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
const directory = 'docs/superpowers/compatibility/chart-resync/';
const record = JSON.parse(read(directory + 'predecessor.json'));
for (const [path, binding] of Object.entries(record.files)) {
	test(`Chart resync preserves only its exact historical predecessor: ${path}`, () => {
		assert.equal(sha(projectParallelInput(path, read(path), binding.previousSha256)), binding.previousSha256);
		const drift = Buffer.concat([read(path), Buffer.from('\nUNRECORDED_DRIFT\n')]);
		assert.notEqual(sha(projectParallelInput(path, drift, binding.previousSha256)), binding.previousSha256);
	});
}
test('fixed chart resync corpus preserves all finite cases, predicates and no-op Drive behavior', () => {
	const source = JSON.parse(read(directory + 'source-observations.json'));
	assert.equal(source.upstreamCommit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.deepEqual(source.driveEvents, []);
	assert.equal(source.inputs.length, 6);
	assert.equal(source.counts.length, 6);
	assert.deepEqual(source.cases.map(item => item.id), ['order-success', 'order-drive', 'order-notes', 'order-users']);
	assert.deepEqual(source.cases[0].events, ['drive', 'notes', 'users']);
	assert.equal(source.schedule.pattern, '0 0 * * *');
});
