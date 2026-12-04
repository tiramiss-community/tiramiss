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
const directory = 'docs/superpowers/compatibility/browser-tools/';

test('browser-tool HTTP proof binds pinned views and every measured consumer', () => {
	const receipt = JSON.parse(read(directory + 'verification.json'));
	assert.equal(receipt.upstreamRevision, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(receipt.upstreamFullApplicationMeasured, false);
	assert.equal(receipt.sourceHttpCases, 8);
	assert.equal(receipt.assetConnectionCases, 2);
	for (const [path, digest] of Object.entries(receipt.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), digest)), digest, path);
	}
	const fixtures = 'packages/backend-next/test/fixtures/browser-tools/';
	const manifest = JSON.parse(read(fixtures + 'manifest.json'));
	assert.equal(manifest.revision, receipt.upstreamRevision);
	assert.equal(manifest.version, '2026.10.1-alpha.0');
	for (const [name, record] of Object.entries(manifest.files)) {
		assert.equal(sha(read(`${fixtures}${name}.tsx.txt`)), record.sha256);
	}
});

test('browser-tool extension retains historical browser-control and inventory inputs', () => {
	const predecessor = JSON.parse(read(directory + 'predecessor.json'));
	for (const [path, binding] of Object.entries(predecessor.files)) {
		assert.equal(sha(projectParallelInput(path, read(path), binding.previousSha256)), binding.previousSha256, path);
	}
});
