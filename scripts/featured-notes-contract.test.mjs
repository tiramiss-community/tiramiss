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

const root = new URL('../', import.meta.url);
const fixtureRoot = 'packages/backend-next/test/fixtures/featured-notes/';
const recordRoot = 'docs/superpowers/compatibility/featured-notes/';
const ledger = 'docs/superpowers/compatibility/backend-inventory/';
const read = path => readFileSync(new URL(path, root));
const json = path => JSON.parse(read(path));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const evidence = json(recordRoot + 'evidence.json');

test('featured note source fixtures match the pinned Misskey commit', () => {
	const manifest = json(fixtureRoot + 'manifest.json');
	assert.equal(manifest.upstreamCommit, evidence.upstreamCommit);
	assert.deepEqual(Object.keys(manifest.files).sort(), ['FeaturedService', 'QueryService', 'featured', 'is-user-related']);
	for (const { source, fixture, sha256 } of Object.values(manifest.files)) {
		assert.equal(sha(read(fixtureRoot + fixture)), sha256, source);
		assert.equal(sha(execFileSync('git', ['show', `${manifest.upstreamCommit}:${source}`], { cwd: root })), sha256, source);
	}
	for (const [path, expected] of Object.entries(evidence.sourceChecks)) {
		assert.equal(sha(execFileSync('git', ['show', `${evidence.upstreamCommit}:${path}`], { cwd: root })), expected, path);
	}
});

test('featured note comparison inputs and ledger preserve their recorded scope', () => {
	for (const [path, digest] of Object.entries(evidence.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), digest)), digest, path);
	}

	const byId = new Map(json(ledger + 'contracts.json').contracts.map(row => [row.id, row]));
	for (const [id, status] of Object.entries(evidence.statuses)) {
		const row = byId.get(id);
		assert.equal(row.status, status, id);
		assert.equal(row.evidenceRevision, evidence.implementationRevision, id);
		assert.ok(row.verification.includes('packages/backend-next/test/integration/featured-notes.test.ts'), id);
	}
	const correction = json('docs/backend-next/backlog.json').currentCorrections.find(row => row.key === '185-featured-read');
	assert.equal(correction.implementationBaseline, evidence.implementationRevision);
	assert.equal(correction.sourceRevision, evidence.upstreamCommit);
});

test('shared inputs reconstruct the exact pre-featured bytes and expose unrecorded edits', () => {
	const record = json(recordRoot + 'predecessor.json');
	for (const [path, { previousSha256, currentSha256 }] of Object.entries(record.files)) {
		const current = read(path);
		assert.equal(sha(projectParallelInput(path, current, currentSha256)), currentSha256, path);
		const previous = execFileSync('git', ['show', `${record.baseline}:${path}`], { cwd: root, maxBuffer: 8 * 1024 * 1024 });
		assert.equal(sha(previous), previousSha256, path);
		assert.deepEqual(projectParallelInput(path, current, previousSha256), previous, path);

		const changed = Buffer.concat([current, Buffer.from('\nunrecorded edit\n')]);
		assert.deepEqual(projectParallelInput(path, changed, previousSha256), changed, path);
	}
});
