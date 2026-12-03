/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput, projectRecordedChanges } from './parallel-inputs.mjs';
const root = new URL('../', import.meta.url);
const directory = 'docs/superpowers/compatibility/external-resources/';
const read = path => readFileSync(new URL(path, root));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const record = JSON.parse(read(directory + 'compatibility-predecessor.json'));

test('fixed external-resource/RSS source observations and API gates reproduce', () => {
	execFileSync(process.execPath, [new URL(directory + 'source-probe.mjs', root).pathname, '--check'], { cwd: root, stdio: 'pipe' });
	const observed = JSON.parse(read(directory + 'observations.json'));
	assert.equal(observed.corpusSha256, hash(read(directory + 'corpus.json')));
	assert.equal(observed.results.length, 20);
	assert.equal(observed.accessOrder.length, 4);
	assert.equal(observed.sharing.started, 32);
	assert.equal(observed.sharing.overLimit.error, 'FETCH_RSS_UNAVAILABLE');
	assert.equal(observed.sharing.active, 0);
	assert.equal(observed.sharing.pending, 0);
});
for (const [path, binding] of Object.entries(record.files)) {
	test(`external-resource additions preserve exact historical bytes: ${path}`, () => {
		const before = execFileSync('git', ['show', `${record.baseline}:${path}`], { cwd: root, maxBuffer: 16 * 1024 * 1024 });
		assert.equal(hash(before), binding.previousSha256);
		const current = projectParallelInput(path, read(path), binding.currentSha256);
		assert.equal(hash(current), binding.currentSha256);
		assert.deepEqual(projectRecordedChanges([binding], current, binding.previousSha256), before);
		assert.deepEqual(projectParallelInput(path, read(path), binding.previousSha256), before);
		const drift = Buffer.concat([read(path), Buffer.from('\n')]);
		assert.deepEqual(projectParallelInput(path, drift, binding.previousSha256), drift);
	});
}
test('external-resource evidence updates only its two owned API statuses', () => {
	const rows = JSON.parse(read('docs/superpowers/compatibility/backend-inventory/contracts.json')).contracts;
	for (const name of ['fetch-external-resources', 'fetch-rss']) {
		const row = rows.find(row => row.id === `api:${name}`);
		assert.equal(row.status, 'verified');
		assert.ok(row.implementation.includes('packages/backend-next/src/composition/external-resources-http.ts'));
		assert.ok(row.verification.includes(directory + 'observations.json'));
	}
});
