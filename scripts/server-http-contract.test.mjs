/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectServerHttpAdapter } from './server-http-predecessor.mjs';
import { projectParallelInput } from './parallel-inputs.mjs';
const read = path => readFileSync(new URL('../' + path, import.meta.url));
const hash = value => createHash('sha256').update(value).digest('hex');
const directory = 'docs/superpowers/compatibility/server-http/';
const receipt = JSON.parse(read(directory + 'verification.json'));

test('HTTP slice preserves exact shared predecessors and rejects unknown drift', () => {
	for (const [path, binding] of Object.entries(JSON.parse(read(directory + 'predecessor.json')).files)) {
		const current = projectParallelInput(path, read(path), binding.currentSha256);
		assert.equal(hash(current), binding.currentSha256, path);
		assert.equal(hash(projectParallelInput(path, current, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([current, Buffer.from('unrecorded drift')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift, path);
	}
	for (const [path, expected] of Object.entries(receipt.inputSha256)) {
		assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
	}
});

test('HTTP source observations bind the fixed hook source and all finite inputs', () => {
	const observations = JSON.parse(read(directory + 'observations.json'));
	const corpus = JSON.parse(read(directory + 'corpus.json'));
	assert.equal(observations.upstreamRevision, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(observations.corpusSha256, hash(read(directory + 'corpus.json')));
	assert.equal(observations.cases.length, 25);
	assert.deepEqual(observations.cases.map(item => item.id), corpus.cases.map(item => item.id));
	assert.equal(new Set(corpus.cases.map(item => item.id)).size, 25);
	assert.equal(receipt.status, 'partial');
	assert.equal(receipt.remaining.length, 3);
});

test('HTTP helper is represented by seven partial inventory rows without closing the parent', () => {
	const inventory = JSON.parse(read('docs/superpowers/compatibility/backend-inventory/contracts.json'));
	for (const id of ['config:disableHsts', 'meta-setting:allowExternalApRedirect', 'responsibility:web-wellknown-nodeinfo:10', 'responsibility:web-wellknown-nodeinfo:11', 'responsibility:web-wellknown-nodeinfo:13', 'responsibility:web-wellknown-nodeinfo:14', 'service:ServerService']) {
		const row = inventory.contracts.find(item => item.id === id);
		assert.equal(row.status, 'partial');
		assert(row.implementation.includes('packages/backend-next/src/http/server-headers.ts'));
		assert.match(row.note, /未完了/);
	}
});

test('HTTP adapter reader requires measured current bytes before returning its predecessor', () => {
	const proof = JSON.parse(read(directory + 'predecessor.json'));
	for (const path of ['packages/backend-next/src/http/activitypub-actor-api.ts', 'packages/backend-next/src/http/activitypub-notes-api.ts']) {
		const binding = proof.files[path];
		const current = read(path);
		assert.equal(hash(projectServerHttpAdapter(path, current)), binding.previousSha256);
		const old = projectParallelInput(path, current, binding.previousSha256);
		assert.throws(() => projectServerHttpAdapter(path, old), /current.*drift/);
		assert.throws(() => projectServerHttpAdapter(path, Buffer.concat([current, Buffer.from('drift')])), /current.*drift/);
	}
});
