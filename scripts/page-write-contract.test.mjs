/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { projectParallelInput } from './parallel-inputs.mjs';

const directory = 'docs/superpowers/compatibility/page-write/';
const read = path => readFileSync(new URL('../' + path, import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sourceRoot = process.env.BACKEND_NEXT_UPSTREAM_PATH ?? fileURLToPath(new URL('../', import.meta.url));
const json = path => JSON.parse(read(path));
const verification = json(directory + 'verification.json');

test('the Page write observations pair the fixed source, fixture, fault and lock cases', () => {
	const corpus = json(directory + 'corpus.json');
	const observations = json(directory + 'observations.json');
	assert.equal(observations.upstreamCommit, verification.upstreamRevision);
	assert.equal(verification.upstreamRevision, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(observations.corpusSha256, digest(read(directory + 'corpus.json')));
	assert.deepEqual(observations.cases.map(row => row.id), corpus.cases.map(row => row.id));
	assert.equal(new Set(corpus.cases.map(row => row.id)).size, corpus.cases.length);
	assert.equal(observations.cases.length + observations.concurrency.length, verification.sourceCases);
	assert.deepEqual(observations.concurrency.map(row => row.id), ['update-update', 'update-delete', 'same-name-create', 'same-name-between-lookups', 'create-update-after-insert']);
	const inserted = observations.concurrency.find(row => row.id === 'same-name-create');
	const secondLookup = observations.concurrency.find(row => row.id === 'same-name-between-lookups');
	assert.deepEqual(inserted.statuses, [200, 500]);
	assert.deepEqual(secondLookup.statuses, [200, 400]);
	assert.equal(secondLookup.error.code, 'NAME_ALREADY_EXISTS');
	assert.equal(secondLookup.pageCount, 1);
	assert.deepEqual(secondLookup.counts, inserted.counts);
	const createThenUpdate = observations.concurrency.find(row => row.id === 'create-update-after-insert');
	assert.deepEqual(createThenUpdate.statuses, [200, 204]);
	assert.deepEqual(createThenUpdate.counts, { notea: 2, noteb: 3, notec: 0 });
	assert.deepEqual(createThenUpdate.responseContent, [{ type: 'note', note: 'noteb' }]);
	assert.deepEqual(createThenUpdate.storedContent, createThenUpdate.responseContent);
	for (const file of ['core/PageService.ts', 'core/ModerationLogService.ts', ...['create', 'update', 'delete'].map(name => `server/api/endpoints/pages/${name}.ts`)]) {
		assert.ok(observations.manifest.some(row => row.path === 'packages/backend/src/' + file), file);
	}
	for (const { path, sha256 } of observations.manifest) {
		assert.equal(digest(execFileSync('git', ['-C', sourceRoot, 'show', `${verification.upstreamRevision}:${path}`])), sha256, path);
	}
});

test('the Page write verification retains the measured files and archived logs', () => {
	assert.equal(verification.upstreamFullServerMeasured, false);
	for (const [path, sha256] of Object.entries(verification.inputs)) {
		assert.equal(digest(projectParallelInput(path, read(path), sha256)), sha256, path);
	}
	for (const { log, logSha256, passed, files } of verification.runs) {
		const recorded = read(log);
		assert.equal(digest(recorded), logSha256, log);
		if (passed !== undefined) {
			assert.ok(recorded.includes(`Tests  ${passed} passed (${passed})`), log);
			assert.ok(recorded.includes(`Test Files  ${files} passed (${files})`), log);
		}
	}
});

test('the Page write compatibility projection restores the recorded prior inputs without accepting unknown bytes', () => {
	const component = json(directory + 'compatibility-predecessor.json');
	assert.equal(component.baseline, verification.baseRevision);
	for (const [path, binding] of Object.entries(component.files)) {
		const current = projectParallelInput(path, read(path), binding.currentSha256);
		assert.equal(digest(current), binding.currentSha256, path);
		assert.equal(digest(projectParallelInput(path, current, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([current, Buffer.from('\n')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift, path);
	}
});
