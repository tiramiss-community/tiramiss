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
	for (const path of ['core/IdService.ts', 'core/QueryService.ts', 'core/entities/PageEntityService.ts', 'core/entities/PageLikeEntityService.ts', 'core/entities/DriveFileEntityService.ts', ...['pages/like', 'pages/unlike', 'pages/featured', 'i/pages', 'i/page-likes', 'users/pages'].map(name => `server/api/endpoints/${name}.ts`)]) {
		assert(observations.manifest.some(row => row.path === 'packages/backend/src/' + path), `missing required source module: ${path}`);
	}
	const sourceRoot = process.env.BACKEND_NEXT_UPSTREAM_PATH ?? new URL('../', import.meta.url).pathname;
	for (const row of observations.manifest) {
		const bytes = execFileSync('git', ['-C', sourceRoot, 'show', `${observations.upstreamCommit}:${row.path}`]);
		assert.equal(hash(bytes), row.sha256, row.path);
		assert.equal(execFileSync('git', ['-C', sourceRoot, 'rev-parse', `${observations.upstreamCommit}:${row.path}`]).toString().trim(), row.gitBlob);
	}
	assert.deepEqual(observations.meta.map(row => row.name).sort(), ['i/page-likes', 'i/pages', 'pages/featured', 'pages/like', 'pages/unlike', 'users/pages']);
});

test('Page like verification retains exact measured inputs and archived logs', () => {
	const receipt = JSON.parse(read(directory + 'verification.json'));
	assert.equal(receipt.upstreamRevision, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(receipt.upstreamFullServerMeasured, false);
	for (const [path, digest] of Object.entries(receipt.inputs)) {
		assert.equal(hash(projectParallelInput(path, read(path), digest)), digest, path);
	}
	for (const run of receipt.runs) {
		assert.equal(hash(read(run.log)), run.logSha256, run.name);
	}
});


test('the six Page route assertions restore only their exact measured predecessor', () => {
	const path = 'packages/backend-next/test/unit/composition/http-app.test.ts';
	const component = JSON.parse(read(directory + 'route-component.json'));
	const binding = component.files[path];
	const actual = projectParallelInput(path, read(path), binding.currentSha256);
	assert.equal(hash(actual), binding.currentSha256);
	assert.equal(hash(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256);
	assert.deepEqual(binding.patches.map(patch => patch.insert), [", '/api/pages/like', '/api/pages/unlike', '/api/i/pages', '/api/i/page-likes', '/api/users/pages', '/api/pages/featured'"]);
	for (const drift of [Buffer.concat([actual, Buffer.from('\n')]), Buffer.from(actual.toString().replace('createBackendHttpApp', 'changedBackendHttpApp'))]) {
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
	}
});


test('Page and favorite route assertions share an exact predecessor and preserve each independent component', () => {
	const path = 'packages/backend-next/test/unit/composition/http-app.test.ts';
	const page = JSON.parse(read(directory + 'route-component.json')).files[path];
	const favorite = JSON.parse(read(directory + 'favorites-component.json')).files[path];
	const own = projectParallelInput(path, read(path), page.currentSha256);
	const combined = Buffer.from(own.toString().replace("'/api/notes/thread-muting/delete'", "'/api/notes/thread-muting/delete', '/api/i/favorites'"));
	assert.equal(hash(combined), 'fa396cd61518e53cc5b8d7f81996fab028ec43eda0fc4591e45377bff63ff05e');
	assert.equal(page.previousSha256, favorite.previousSha256);
	for (const digest of [page.currentSha256, favorite.currentSha256, page.previousSha256, '32ec236ef523e7a4d39db6a7b1da8d4206a53963170490ae4a1a63ebc150259c', '03ce198de406105fdafe55f4639c610b9ef83b1c0ec80ab890bce0e216261640', '8cfae21fa55df672aea7c8bfa17dde332e51024dfcbfa4abb2ec19ebf21e9086']) {
		assert.equal(hash(projectParallelInput(path, combined, digest)), digest);
		const drift = Buffer.concat([combined, Buffer.from('unexpected drift')]);
		assert.equal(projectParallelInput(path, drift, digest), drift);
	}
});
