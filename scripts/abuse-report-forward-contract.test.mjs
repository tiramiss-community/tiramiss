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
const directory = 'docs/superpowers/compatibility/abuse-report-forward/';
const fixture = 'packages/backend-next/test/fixtures/abuse-report-forward/';
const evidence = JSON.parse(read(directory + 'evidence.json'));

test('#536 retains the measured inputs and pinned source fixture hashes', () => {
	for (const [path, expected] of Object.entries(evidence.inputs)) {
		assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
	}
	const manifest = JSON.parse(read(fixture + 'manifest.json'));
	assert.equal(manifest.revision, evidence.sourceRevision);
	for (const [name, file] of Object.entries(manifest.files)) {
		assert.equal(hash(read(fixture + name + '.ts.txt')), file.sha256, name);
	}
});

test('the catalog links the five #536 contracts to the comparison evidence', () => {
	const catalog = JSON.parse(read('docs/superpowers/compatibility/backend-inventory/contracts.json'));
	const rows = new Map(catalog.contracts.map(row => [row.id, row]));
	for (const id of evidence.verifiedIds) {
		const row = rows.get(id);
		assert.equal(row.status, 'verified', id);
		assert.equal(row.evidenceRevision, evidence.implementationRevision, id);
		assert.ok(row.verification.includes(directory + 'README.md'), id);
	}
});
