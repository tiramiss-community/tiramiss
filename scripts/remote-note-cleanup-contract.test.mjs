/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';
const directory = 'docs/superpowers/compatibility/remote-note-cleanup/';
const read = path => readFileSync(new URL('../' + path, import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('remote cleanup observations bind fixed source and all finite fixture cases', () => {
	const corpus = JSON.parse(read(directory + 'corpus.json'));
	const observed = JSON.parse(read(directory + 'observations.json'));
	assert.equal(observed.upstreamCommit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(observed.corpusSha256, hash(read(directory + 'corpus.json')));
	assert.equal(corpus.cases.length, 26);
	assert.equal(new Set(corpus.cases.map(row => row.id)).size, 26);
	assert.deepEqual(observed.cases.map(row => row.id), corpus.cases.map(row => row.id));
	for (const row of [observed.source, observed.schedulerSource]) {
		const bytes = execFileSync('git', ['show', `${observed.upstreamCommit}:${row.path}`]);
		assert.equal(hash(bytes), row.sha256);
		assert.equal(execFileSync('git', ['rev-parse', `${observed.upstreamCommit}:${row.path}`]).toString().trim(), row.gitBlob);
	}
	assert.deepEqual(observed.worker, { state: 'completed', rows: 0, cursor: null });
	assert.equal(observed.schedule.pattern, '0 4 * * *');
	assert.equal(observed.cases.find(row => row.id === 'race-restrict').outcome.transientErrors, 1);
	assert.equal(observed.cases.find(row => row.id === 'race-database').outcome.errorCode, 'P0001');
	assert.deepEqual(observed.cases.find(row => row.id === 'timeout-skip').limits.slice(0, 4), [100, 25, 10, 10]);
});

test('remote cleanup preserves only exact shared predecessors and rejects further input drift', () => {
	const record = JSON.parse(read(directory + 'runtime-component.json'));
	assert.equal(record.baseline, '9cd6d27404');
	for (const [path, binding] of Object.entries(record.files)) {
		const bytes = projectParallelInput(path, read(path), binding.currentSha256);
		assert.equal(hash(bytes), binding.currentSha256, path);
		assert.equal(hash(projectParallelInput(path, bytes, binding.previousSha256)), binding.previousSha256, path);
		const changed = Buffer.concat([bytes, Buffer.from('unexpected drift')]);
		assert.equal(projectParallelInput(path, changed, binding.previousSha256), changed);
	}
});

test('remote cleanup measured inputs and successful logs remain tied to the immutable product revision', () => {
	const receipt = JSON.parse(read(directory + 'verification.json'));
	assert.equal(receipt.productRevision, 'fe5d9e4b1208e6e3db5cf895c5d9b4f92ce32c9a');
	assert.equal(receipt.upstreamFullServerMeasured, false);
	for (const [path, digest] of Object.entries(receipt.inputs)) {
		assert.equal(hash(projectParallelInput(path, read(path), digest)), digest, path);
		assert.equal(hash(execFileSync('git', ['show', `${receipt.productRevision}:${path}`])), digest, path);
	}
	assert.deepEqual(receipt.runs.map(row => row.name), ['sync', 'build', 'typecheck', 'source', 'unit', 'integration', 'process', 'shipping']);
	for (const run of receipt.runs) {
		assert.equal(run.status, 'PASS');
		assert.equal(run.exitCode, 0);
		const bytes = read(run.log);
		assert.equal(hash(bytes), run.logSha256);
		if (['unit', 'integration', 'process'].includes(run.name)) {
			assert.match(bytes.toString(), new RegExp(`Tests\\s+${run.testCount} passed \\(${run.testCount}\\)`));
			assert.doesNotMatch(bytes.toString(), /Tests.*failed/);
		}
	}
	assert.deepEqual(receipt.runs.filter(row => row.testCount !== null).map(row => row.testCount), [26, 29, 50, 20]);
	for (const failure of receipt.initialFailures) assert.equal(hash(read(failure.log)), failure.logSha256);
});

test('cleanup CI mock updates preserve exactly three historical test inputs', () => {
	const component = JSON.parse(read(directory + 'unit-mocks-component.json'));
	assert.equal(component.baseline, '2b7092e4f936406f1a30b64f1ce76de68b2637f7');
	assert.equal(Object.keys(component.files).length, 3);
	for (const [path, binding] of Object.entries(component.files)) {
		const current = projectParallelInput(path, read(path), binding.currentSha256);
		assert.equal(hash(current), binding.currentSha256);
		assert.equal(hash(projectParallelInput(path, current, binding.previousSha256)), binding.previousSha256);
		const drift = Buffer.concat([current, Buffer.from('unrecorded change')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
	}
});

test('cleanup CI validation keeps the runtime receipt and full isolated unit result distinct', () => {
	const record = JSON.parse(read(directory + 'ci-validation.json'));
	assert.equal(record.baseRevision, '2b7092e4f936406f1a30b64f1ce76de68b2637f7');
	for (const [path, digest] of Object.entries({ ...record.runtimeSourceInputs, ...record.inputs })) {
		assert.equal(hash(projectParallelInput(path, read(path), digest)), digest, path);
	}
	for (const run of record.runs) {
		assert.equal(run.status, 'PASS');
		assert.equal(run.exitCode, 0);
		const bytes = read(run.log);
		assert.equal(hash(bytes), run.logSha256);
		if (run.name === 'ci-full-unit') {
			assert.equal(run.testCount, 6033);
			assert.equal(run.skipped, 1);
			assert.match(bytes.toString(), /Tests\s+6033 passed \| 1 skipped \(6034\)/);
		}
	}
	assert.equal(record.initialFailure.testCount, 28);
	assert.equal(hash(read(record.initialFailure.log)), record.initialFailure.logSha256);
});

test('cleanup payload metadata preserves exact runtime and affected test predecessors', () => {
	const component = JSON.parse(read(directory + 'payload-version-component.json'));
	assert.equal(component.baseline, '49b5818311019c3f68fe26fa61a3781fa2a3a652');
	assert.equal(Object.keys(component.files).length, 3);
	for (const [path, binding] of Object.entries(component.files)) {
		const current = projectParallelInput(path, read(path), binding.currentSha256);
		assert.equal(hash(current), binding.currentSha256);
		assert.equal(hash(projectParallelInput(path, current, binding.previousSha256)), binding.previousSha256);
		const drift = Buffer.concat([current, Buffer.from('unexpected format change')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
	}
});

test('cleanup payload version validation keeps pinned source observations unchanged and binds fresh runs', () => {
	const record = JSON.parse(read(directory + 'payload-version-validation.json'));
	assert.equal(record.baseRevision, '49b5818311019c3f68fe26fa61a3781fa2a3a652');
	assert.equal(record.reviewFinding, 4740485578);
	assert.deepEqual(record.supportedPayloads, [{}, { schemaVersion: 1 }]);
	assert.equal(record.upstreamObservationsSha256, hash(read(directory + 'observations.json')));
	for (const [path, digest] of Object.entries(record.inputs)) assert.equal(hash(projectParallelInput(path, read(path), digest)), digest, path);
	assert.deepEqual(record.runs.filter(run => run.testCount !== null).map(run => run.testCount), [18, 6051, 28, 2, 4]);
	for (const run of record.runs) {
		assert.equal(run.status, 'PASS');
		assert.equal(run.exitCode, 0);
		const bytes = read(run.log);
		assert.equal(hash(bytes), run.logSha256);
		if (run.name === 'payload-full-unit') assert.match(bytes.toString(), /Tests\s+6051 passed \| 1 skipped \(6052\)/);
	}
	for (const initial of record.initialFailures) assert.equal(hash(read(initial.log)), initial.logSha256);
});
