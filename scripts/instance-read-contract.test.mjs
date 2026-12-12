/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';

const directory = 'docs/superpowers/compatibility/instance-read/';
const read = path => readFileSync(new URL('../' + path, import.meta.url));
const json = path => JSON.parse(read(path));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const evidence = json(directory + 'evidence.json');
const predecessor = json(directory + 'predecessor.json');

test('Instance read observations and their HTTP consumers still match the measured files', () => {
	for (const [path, hash] of Object.entries(evidence.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), hash)), hash, path);
	}
	const observations = json(directory + 'observations.json');
	assert.equal(observations.source, evidence.sourceRevision);
	assert.equal(observations.cases.length, evidence.sourceObservations);
	assert.deepEqual([...new Set(observations.cases.map(item => item.operation))].sort(), ['instances', 'peers', 'show-instance', 'stats']);
});

test('Instance read inventory records five verified rows and the pending UserDetailed reads', () => {
	const path = 'docs/superpowers/compatibility/backend-inventory/contracts.json';
	const binding = predecessor.files[path];
	const bytes = projectParallelInput(path, read(path), binding.currentSha256);
	assert.equal(sha(bytes), binding.currentSha256);
	const rows = new Map(JSON.parse(bytes).contracts.map(row => [row.id, row]));
	for (const id of evidence.verifiedIds) {
		const row = rows.get(id);
		assert.equal(row.status, 'verified', id);
		assert.equal(row.evidenceRevision, evidence.implementationRevision, id);
		assert.ok(row.verification.includes(directory + 'observations.json'), id);
	}
	for (const id of evidence.pendingIds) {
		assert.equal(rows.get(id).status, 'not_implemented', id);
	}
	assert.equal(rows.get('service:QueryService').status, 'not_implemented');
});
