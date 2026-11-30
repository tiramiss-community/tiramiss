/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';
const directory = 'docs/superpowers/compatibility/invites/';
const read = path => readFileSync(new URL('../' + path, import.meta.url));
const sha = value => createHash('sha256').update(value).digest('hex');
test('invite corpus and observations retain the exact pinned source and cases', () => {
	const corpus = JSON.parse(read(directory + 'corpus.json'));
	const source = JSON.parse(read(directory + 'observations.json'));
	assert.equal(source.upstreamCommit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(source.corpusSha256, sha(read(directory + 'corpus.json')));
	assert.equal(corpus.cases.length, 56);
	assert.equal(new Set(corpus.cases.map(row => row.id)).size, corpus.cases.length);
	assert.deepEqual(source.cases.map(row => row.id), corpus.cases.map(row => row.id));
	for (const path of ['core/entities/InviteCodeEntityService.ts', 'core/QueryService.ts', 'core/IdService.ts', 'misc/generate-invite-code.ts', 'misc/secure-rndstr.ts', 'models/_.ts', 'server/api/ApiCallService.ts', ...['create', 'delete', 'limit', 'list'].map(operation => `server/api/endpoints/invite/${operation}.ts`)]) {
		assert(source.manifest.some(row => row.path === 'packages/backend/src/' + path), path);
	}
	for (const row of source.manifest) {
		const root = process.env.BACKEND_NEXT_UPSTREAM_PATH ?? new URL('../', import.meta.url).pathname;
		const bytes = execFileSync('git', ['-C', root, 'show', `${source.upstreamCommit}:${row.path}`]);
		assert.equal(sha(bytes), row.sha256, row.path);
		assert.equal(execFileSync('git', ['-C', root, 'rev-parse', `${source.upstreamCommit}:${row.path}`]).toString().trim(), row.gitBlob);
	}
});
test('invite receipt binds measured input and every preserved log', () => {
	const receipt = JSON.parse(read(directory + 'verification.json'));
	assert.equal(receipt.upstreamFullServerMeasured, false);
	for (const [path, digest] of Object.entries(receipt.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), digest)), digest, path);
	}
	for (const run of receipt.runs) {
		assert.equal(sha(read(run.log)), run.logSha256, run.name);
	}
});


test('initial invite measurement keeps exact original input bytes and logs', () => {
	const previous = JSON.parse(read(directory + 'archive/initial-verification.json'));
	const inputs = JSON.parse(read(directory + 'archive/initial-inputs.json'));
	for (const [path, digest] of Object.entries(previous.inputs)) {
		assert.equal(sha(inputs[path]), digest, path);
	}
	for (const run of previous.runs) {
		assert.equal(sha(read(run.log)), run.logSha256, run.name);
	}
});
