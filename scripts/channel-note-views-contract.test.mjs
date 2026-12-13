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
const fixtureRoot = 'packages/backend-next/test/fixtures/';
const recordRoot = 'docs/superpowers/compatibility/channel-note-views/';
const ledger = 'docs/superpowers/compatibility/backend-inventory/';
const read = path => readFileSync(new URL(path, root));
const json = path => JSON.parse(read(path));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const historical = (revision, path) =>
	execFileSync('git', ['show', `${revision}:${path}`], { cwd: root, maxBuffer: 8 * 1024 * 1024 });
const evidence = json(recordRoot + 'evidence.json');

test('channel and featured comparator inputs match the fixed Misskey commit', () => {
	for (const directory of ['channel-note-views', 'public-timelines']) {
		const manifest = json(fixtureRoot + directory + '/manifest.json');
		assert.equal(manifest.upstreamCommit, evidence.upstreamCommit);
		for (const { path, fixture, sha256 } of Object.values(manifest.files)) {
			assert.equal(sha(read(fixtureRoot + directory + '/' + fixture)), sha256, path);
			assert.equal(sha(historical(manifest.upstreamCommit, path)), sha256, path);
		}
	}
});

test('the #506 ledger and compared files resolve to their recorded proofs', () => {
	for (const [path, digest] of Object.entries(evidence.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), digest)), digest, path);
	}

	const catalogs = {
		contracts: json(ledger + 'contracts.json').contracts,
		audit: json(ledger + 'audit-items.json').items,
	};
	for (const [id, status] of Object.entries(evidence.statuses)) {
		for (const rows of id.startsWith('responsibility:') ? [catalogs.contracts, catalogs.audit] : [catalogs.contracts]) {
			const row = rows.find(row => row.id === id);
			assert.equal(row.status, status, id);
			assert.equal(row.evidenceRevision, evidence.implementationRevision, id);
			assert.ok(row.verification.includes('packages/backend-next/test/integration/channel-note-views.test.ts'), id);
		}
	}
	const correction = json('docs/backend-next/backlog.json').currentCorrections.find(row => row.key === '187-collection-note-views');
	assert.equal(correction.implementationBaseline, evidence.implementationRevision);
	assert.equal(correction.sourceRevision, evidence.upstreamCommit);
});

test('recorded changes reconstruct prior shared inputs and do not mask unrecorded drift', () => {
	const record = json(recordRoot + 'predecessor.json');
	for (const [path, { previousSha256, currentSha256 }] of Object.entries(record.files)) {
		const current = read(path);
		const previous = historical(record.baseline, path);
		assert.equal(sha(previous), previousSha256, path);
		assert.deepEqual(projectParallelInput(path, current, previousSha256), previous, path);
		assert.equal(sha(projectParallelInput(path, current, currentSha256)), currentSha256, path);

		const edited = Buffer.concat([current, Buffer.from('\nunrecorded edit\n')]);
		assert.deepEqual(projectParallelInput(path, edited, previousSha256), edited, path);
	}
});
