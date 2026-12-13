/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';

const directory = 'docs/superpowers/compatibility/moderation-logs-read/';
const read = path => readFileSync(new URL('../' + path, import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const evidence = JSON.parse(read(directory + 'evidence.json'));
const predecessor = JSON.parse(read(directory + 'predecessor.json'));

test('moderation log verification binds the measured implementation and fixed source fixtures', () => {
	for (const [path, hash] of Object.entries(evidence.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), hash)), hash, path);
	}
	const fixtureDir = 'packages/backend-next/test/fixtures/moderation-logs/';
	const manifest = JSON.parse(read(fixtureDir + 'manifest.json'));
	assert.equal(manifest.revision, evidence.sourceRevision);
	for (const [name, file] of Object.entries(manifest.files)) {
		assert.equal(sha(read(fixtureDir + name + '.ts.txt')), file.sha256, name);
	}
});

test('the catalog records the moderation log API and entity service evidence', () => {
	const path = 'docs/superpowers/compatibility/backend-inventory/contracts.json';
	const expected = predecessor.files[path].currentSha256;
	const bytes = projectParallelInput(path, read(path), expected);
	assert.equal(sha(bytes), expected);
	const rows = new Map(JSON.parse(bytes).contracts.map(row => [row.id, row]));
	for (const id of evidence.verifiedIds) {
		assert.equal(rows.get(id).status, 'verified', id);
		assert.equal(rows.get(id).evidenceRevision, evidence.implementationRevision, id);
		assert.ok(rows.get(id).verification.includes(directory + 'README.md'), id);
	}
});
