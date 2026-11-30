/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
const directory = 'docs/superpowers/compatibility/page-likes/';
const read = path => readFileSync(new URL('../' + path, import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('Page like observations bind every fixed source module and the shared corpus', () => {
	const corpus = JSON.parse(read(directory + 'corpus.json'));
	const observations = JSON.parse(read(directory + 'observations.json'));
	assert.equal(observations.upstreamCommit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(observations.corpusSha256, hash(read(directory + 'corpus.json')));
	assert.deepEqual(observations.cases.map(row => row.id), corpus.cases.map(row => row.id));
	assert.equal(new Set(corpus.cases.map(row => row.id)).size, corpus.cases.length);
	for (const row of observations.manifest) {
		const bytes = execFileSync('git', ['show', `${observations.upstreamCommit}:${row.path}`]);
		assert.equal(hash(bytes), row.sha256, row.path);
		assert.equal(execFileSync('git', ['rev-parse', `${observations.upstreamCommit}:${row.path}`]).toString().trim(), row.gitBlob);
	}
	assert.deepEqual(observations.meta.map(row => row.name).sort(), ['i/page-likes', 'i/pages', 'pages/featured', 'pages/like', 'pages/unlike', 'users/pages']);
});

test('Page like verification retains exact measured inputs and archived logs', () => {
	const receipt = JSON.parse(read(directory + 'verification.json'));
	assert.equal(receipt.upstreamRevision, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(receipt.upstreamFullServerMeasured, false);
	for (const [path, digest] of Object.entries(receipt.inputs)) {
		assert.equal(hash(read(path)), digest, path);
	}
	for (const run of receipt.runs) {
		assert.equal(hash(read(run.log)), run.logSha256, run.name);
	}
});
