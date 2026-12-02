/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';
const directory = 'docs/superpowers/compatibility/admin-invites/';
const read = path => readFileSync(new URL('../' + path, import.meta.url));
const sha = value => createHash('sha256').update(value).digest('hex');

test('admin invite observations use exact pinned sources, inputs and all cases', () => {
	const corpus = JSON.parse(read(directory + 'corpus.json'));
	const observations = JSON.parse(read(directory + 'observations.json'));
	assert.equal(observations.upstreamCommit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(observations.corpusSha256, sha(read(directory + 'corpus.json')));
	assert.equal(corpus.cases.length, 50);
	assert.equal(new Set(corpus.cases.map(row => row.id)).size, corpus.cases.length);
	assert.deepEqual(observations.cases.map(row => row.id), corpus.cases.map(row => row.id));
	for (const path of ['core/ModerationLogService.ts', 'core/entities/InviteCodeEntityService.ts', 'models/_.ts', 'server/api/ApiCallService.ts', 'server/api/endpoint-base.ts', ...['create', 'list'].map(name => `server/api/endpoints/admin/invite/${name}.ts`)]) {
		assert(observations.manifest.some(row => row.path === 'packages/backend/src/' + path), path);
	}
	for (const row of observations.manifest) {
		const root = process.env.BACKEND_NEXT_UPSTREAM_PATH ?? fileURLToPath(new URL('../', import.meta.url));
		assert.equal(sha(execFileSync('git', ['-C', root, 'show', `${observations.upstreamCommit}:${row.path}`])), row.sha256, row.path);
	}
});

test('admin invite receipt binds all implementation inputs and original run logs', () => {
	const receipt = JSON.parse(read(directory + 'verification.json'));
	assert.equal(receipt.upstreamFullServerMeasured, false);
	for (const [path, digest] of Object.entries(receipt.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), digest)), digest, path);
	}
	for (const run of receipt.runs) {
		assert.equal(sha(read(run.log)), run.logSha256, run.name);
	}
});


test('original admin invite measurement retains original input bytes and logs', () => {
	const receipt = JSON.parse(read(directory + 'archive/r1-verification.json'));
	const inputs = JSON.parse(read(directory + 'archive/r1-inputs.json'));
	for (const [path, digest] of Object.entries(receipt.inputs)) {
		assert.equal(sha(inputs[path]), digest, path);
	}
	for (const run of receipt.runs) {
		assert.equal(sha(read(run.log)), run.logSha256, run.name);
	}
});


test('R2 admin invite measurement retains original input bytes and logs', () => {
	const receipt = JSON.parse(read(directory + 'archive/r2-verification.json'));
	const inputs = JSON.parse(read(directory + 'archive/r2-inputs.json'));
	for (const [path, digest] of Object.entries(receipt.inputs)) {
		assert.equal(sha(inputs[path]), digest, path);
	}
	for (const run of receipt.runs) {
		assert.equal(sha(read(run.log)), run.logSha256, run.name);
	}
});


test('R3 admin invite measurement retains original input bytes and logs', () => {
	const receipt = JSON.parse(read(directory + 'archive/r3-verification.json'));
	const inputs = JSON.parse(read(directory + 'archive/r3-inputs.json'));
	for (const [path, digest] of Object.entries(receipt.inputs)) {
		assert.equal(sha(inputs[path]), digest, path);
	}
	for (const run of receipt.runs) {
		assert.equal(sha(read(run.log)), run.logSha256, run.name);
	}
});
