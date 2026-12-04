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

test('resync measurement retains exact runtime inputs and validation logs', () => {
	const evidence = JSON.parse(read(directory + 'current-evidence.json'));
	assert.equal(evidence.runtimeRevision, 'ab238cf01abfa1ecf90096b972b087e8c4a14a3e');
	assert.equal(evidence.productReleaseApproved, false);
	for (const [path, expected] of Object.entries({ ...evidence.inputs, ...evidence.metadataInputs })) {
		assert.equal(sha(projectParallelInput(path, read(path), expected)), expected, path);
	}
	assert.deepEqual(evidence.runs.map(run => run.name), ['source', 'build', 'typecheck', 'unit', 'integration', 'process', 'shipping']);
	for (const run of evidence.runs) {
		assert.equal(run.result, 'PASS');
		assert.equal(sha(read(run.log)), run.sha256, run.name);
	}
});

test('resync inventory updates only its job and scheduler while Drive remains partial', () => {
	const { contracts } = JSON.parse(read('docs/superpowers/compatibility/backend-inventory/contracts.json'));
	for (const id of ['job:packages/backend/src/queue/QueueProcessorService.ts:171', 'schedule:resyncCharts']) {
		const row = contracts.find(row => row.id === id);
		assert.equal(row.status, 'verified');
		assert.equal(row.evidenceRevision, 'ab238cf01abfa1ecf90096b972b087e8c4a14a3e');
	}
	for (const id of ['api:charts/drive', 'api:charts/user/drive', 'chart:drive', 'chart:per-user-drive']) {
		assert.equal(contracts.find(row => row.id === id).status, 'partial');
	}
	for (const [path, binding] of Object.entries(JSON.parse(read(directory + 'inventory-predecessor.json')).files)) {
		assert.equal(sha(projectParallelInput(path, read(path), binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([read(path), Buffer.from('\nUNRECORDED_DRIFT\n')]);
		assert.notEqual(sha(projectParallelInput(path, drift, binding.previousSha256)), binding.previousSha256, path);
	}
});

test('Web review fixes retain previous evidence and bind separate test-only measurements', () => {
	const current = JSON.parse(read(directory + 'current-evidence.json'));
	assert.equal(sha(read(current.reviewEvidence.path)), current.reviewEvidence.sha256);
	const review = JSON.parse(read(current.reviewEvidence.path));
	assert.equal(sha(read(review.preReviewEvidence.path)), review.preReviewEvidence.sha256);
	for (const [path, expected] of Object.entries(review.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), expected)), expected, path);
	}
	for (const run of review.runs) {
		assert.equal(sha(read(run.log)), run.sha256, run.name);
	}
	assert.deepEqual(review.runs.filter(run => run.result === 'PASS').map(run => run.passed), [11, null, 3, 1, 1]);
	assert.equal(review.runs.find(run => run.name === 'resync-integration').skipped, 0);
});
