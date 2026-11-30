/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { observeGuestCall } from '../docs/superpowers/compatibility/flash/guest-outcome.mjs';
import { projectParallelInput } from './parallel-inputs.mjs';
const read = path => readFileSync(new URL('../' + path, import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const directory = 'docs/superpowers/compatibility/flash/';
test('Flash observations bind exact pinned endpoint/packer/entity source and the entire corpus', () => {
	const source = JSON.parse(read(directory + 'observations.json'));
	const corpus = JSON.parse(read(directory + 'corpus.json'));
	assert.equal(source.upstreamCommit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(source.corpusSha256, hash(read(directory + 'corpus.json')));
	assert.deepEqual(source.cases.map(row => row.id), corpus.cases.map(row => row.id));
	assert.equal(new Set(corpus.cases.map(row => row.id)).size, corpus.cases.length);
	assert.equal(source.manifest.length, 12);
	for (const entry of source.manifest) {
		const bytes = execFileSync('git', ['show', `${source.upstreamCommit}:${entry.path}`], { cwd: new URL('../', import.meta.url) });
		assert.equal(hash(bytes), entry.sha256, entry.path);
	}
	assert.equal(source.access.create.prohibitMoved, true);
	assert.equal(source.access.update.prohibitMoved, true);
	assert.equal(source.access.delete.prohibitMoved, undefined);
	assert.equal(source.access.create.limit.max, 10);
	assert.equal(source.access.update.limit.max, 300);
	for (const row of source.guestRateCases) {
		const item = corpus.guestRateCases.find(item => item.id === row.id);
		assert.equal(row.errors.at(-1), item.enabled ? 'RATE_LIMIT_EXCEEDED' : 'CREDENTIAL_REQUIRED');
		assert.equal(row.actors.length, item.enabled ? item.calls : 0);
	}
});
test('Flash additions preserve exact measured predecessors and reject unrecorded drift on every read', () => {
	const component = { files: { ...JSON.parse(read(directory + 'shared-component.json')).files, ...JSON.parse(read(directory + 'guest-gate-component.json')).files } };
	for (const [path, binding] of Object.entries(component.files)) {
		const actual = read(path);
		assert.equal(hash(projectParallelInput(path, actual, binding.currentSha256)), binding.currentSha256, path);
		assert.equal(hash(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([actual, Buffer.from('\nunrecorded drift\n')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
		assert.equal(hash(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256, path);
	}
});
test('Flash verification retains successful measurements, logs and exact current product inputs', () => {
	const receipt = JSON.parse(read(directory + 'verification.json'));
	assert.equal(receipt.upstreamRevision, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(receipt.upstreamFullServerMeasured, false);
	for (const [path, digest] of Object.entries(receipt.inputs)) {
		assert.equal(hash(projectParallelInput(path, read(path), digest)), digest, path);
	}
	for (const run of receipt.runs) {
		assert.equal(run.exitCode, 0, run.name);
		assert.equal(hash(read(run.log)), run.logSha256, run.name);
	}
});

test('R1 archive retains the immutable original evidence without rebinding it to later measurements', () => {
	for (const path of ['README.md', 'corpus.json', 'observations.json', 'source-probe.mjs', 'shared-component.json', 'verification.json', ...['build', 'typecheck', 'unit', 'integration', 'sync', 'sync-tests', 'source', 'shipping', 'near-root'].map(name => `logs/${name}.log`)]) {
		const original = execFileSync('git', ['show', `c097f8888a:${directory}${path}`], { cwd: new URL('../', import.meta.url) });
		assert.equal(hash(read(directory + 'archive/r1/' + path)), hash(original), path);
	}
});

test('guest source observations record successful calls and reject unexpected exception fixtures', async () => {
	class ApiError extends Error {
		constructor(code) { super(code); this.code = code; }
	}
	assert.equal(await observeGuestCall(async () => {}, ApiError), 'OK');
	assert.equal(await observeGuestCall(async () => { throw new ApiError('CREDENTIAL_REQUIRED'); }, ApiError), 'CREDENTIAL_REQUIRED');
	for (const error of [new TypeError('missing stub'), new ReferenceError('missing binding'), { code: 'CREDENTIAL_REQUIRED' }]) {
		await assert.rejects(observeGuestCall(async () => { throw error; }, ApiError), /Unexpected source gate failure/);
	}
});

test('review corrections bind actual primary/standby and guest-probe runs without replacing prior receipts', () => {
	const witness = JSON.parse(read(directory + 'review-corrections.json'));
	assert.equal(witness.upstreamRevision, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.deepEqual(witness.reviewComments, [4740764333, 4740764347, 4740764401]);
	for (const [path, digest] of Object.entries(witness.inputs)) {
		assert.equal(hash(projectParallelInput(path, read(path), digest)), digest, path);
	}
	for (const [path, digest] of Object.entries(witness.preservedReceipts)) {
		assert.equal(hash(read(path)), digest, path);
	}
	for (const run of witness.runs) {
		assert.equal(run.exitCode, 0, run.name);
		assert.equal(hash(read(run.log)), run.logSha256, run.name);
	}
	assert.equal(witness.measurements.replication, 2);
	assert.equal(witness.measurements.physicalStandbyReplayPaused, true);
});
