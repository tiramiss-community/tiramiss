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
const hash = data => createHash('sha256').update(data).digest('hex');
const directory = 'docs/superpowers/compatibility/abuse-reports/';
const evidence = JSON.parse(read(directory + 'evidence.json'));
const fixtureDirectory = 'packages/backend-next/test/fixtures/abuse-reports/';

test('the #349 comparison inputs and pinned source bytes remain identifiable', () => {
	for (const [path, expected] of Object.entries(evidence.inputs)) {
		assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
	}
	const manifest = JSON.parse(read(fixtureDirectory + 'manifest.json'));
	assert.equal(manifest.revision, evidence.sourceRevision);
	for (const [name, file] of Object.entries(manifest.files)) {
		assert.equal(hash(read(fixtureDirectory + name + '.ts.txt')), file.sha256, name);
	}
});

test('the catalog records the #349 evidence and the partial service contract', () => {
	const rows = JSON.parse(read('docs/superpowers/compatibility/backend-inventory/contracts.json')).contracts;
	const byId = new Map(rows.map(row => [row.id, row]));
	for (const [ids, status] of [[evidence.verifiedIds, 'verified'], [evidence.partialIds, 'partial']]) {
		for (const id of ids) {
			const contract = byId.get(id);
			assert.equal(contract.status, status, id);
			assert.equal(contract.evidenceRevision, evidence.implementationRevision, id);
			assert.ok(contract.verification.includes(directory + 'README.md'), id);
		}
	}
});
