/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput, projectRecordedChanges } from './parallel-inputs.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url));
const json = path => JSON.parse(read(path));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const directory = 'docs/superpowers/compatibility/antenna-read/';
const fixture = 'packages/backend-next/test/fixtures/antenna-read/';
const evidence = json(directory + 'evidence.json');
const cursorEvidence = json(directory + 'cursor-evidence.json');
const activityEvidence = json(directory + 'activity-transaction-evidence.json');
const activityPredecessor = json(directory + 'activity-transaction-predecessor.json');
const predecessor = json(directory + 'predecessor.json');

test('#493 binds the fixed source and measured inputs', () => {
	const manifest = json(fixture + 'manifest.json');
	assert.equal(manifest.upstreamCommit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(predecessor.baseline, evidence.implementationBaseline);
	for (const { fixture: name, sha256 } of Object.values(manifest.files)) {
		assert.equal(hash(read(fixture + name)), sha256, name);
	}
	for (const measurement of [evidence, cursorEvidence, activityEvidence]) {
		assert.equal(measurement.sourceRevision, manifest.upstreamCommit);
		for (const [path, expected] of Object.entries(measurement.inputs)) {
			assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
		}
	}
});

test('#493 inventory verifies removal and viewing and retains the comparison references', () => {
	const { contracts } = json('docs/superpowers/compatibility/backend-inventory/contracts.json');
	assert.deepEqual(evidence.verifiedIds, ['api:antennas/notes', 'api:antennas/remove-note']);
	for (const id of evidence.verifiedIds) {
		const entry = contracts.find(row => row.id === id);
		assert.equal(entry.status, 'verified', id);
		assert.ok(entry.verification.includes(directory + 'README.md'), id);
		assert.ok(entry.verification.includes(directory + 'evidence.json'), id);
		assert.ok(entry.verification.includes(directory + 'cursor-evidence.json'), id);
		assert.ok(entry.verification.includes(directory + 'activity-transaction-evidence.json'), id);
	}
	const correction = json('docs/backend-next/backlog.json').currentCorrections.find(item => item.issueNumber === 493);
	assert.equal(correction.implementationBaseline, activityEvidence.implementationRevision);
	assert.equal(correction.audit, directory + 'README.md');
});

for (const [path, binding] of Object.entries({ ...predecessor.files, ...activityPredecessor.files })) {
	test(`#493 component preserves the predecessor and rejects unknown changes in ${path}`, () => {
		const bytes = projectParallelInput(path, read(path), binding.currentSha256);
		assert.equal(hash(bytes), binding.currentSha256);
		assert.equal(hash(projectRecordedChanges([binding], bytes, binding.previousSha256)), binding.previousSha256);
		const drift = Buffer.concat([bytes, Buffer.from('\n')]);
		assert.equal(projectRecordedChanges([binding], drift, binding.previousSha256), drift);
	});
}
