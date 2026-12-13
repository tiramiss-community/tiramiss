/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { projectParallelInput } from './parallel-inputs.mjs';

const root = new URL('../', import.meta.url);
const directory = 'docs/superpowers/compatibility/admin-send-email/';
const read = path => readFileSync(new URL(path, root));
const json = path => JSON.parse(read(path));

test('admin email receipt identifies the measured runtime and inventory contract', () => {
	const receipt = json(directory + 'verification.json');
	const corpus = json(directory + 'corpus.json');
	const observations = json(directory + 'observations.json');
	assert.equal(receipt.sourceRevision, observations.revision);
	assert.equal(receipt.runs.fixedHttpSmtp, observations.observations.length);
	assert.equal(receipt.runs.backendNextHttpSmtp, corpus.length);
	assert.deepEqual(observations.observations.map(row => row.id), corpus.map(row => row.id));
	assert.equal(new Set(corpus.map(row => row.id)).size, corpus.length);
	for (const [path, expected] of Object.entries(receipt.inputs)) {
		assert.equal(createHash('sha256').update(projectParallelInput(path, read(path), expected)).digest('hex'), expected, path);
	}
	const { contracts } = json('docs/superpowers/compatibility/backend-inventory/contracts.json');
	const endpoint = contracts.find(row => row.id === 'api:admin/send-email');
	assert.equal(endpoint.status, 'verified');
	assert.equal(endpoint.evidenceRevision, receipt.implementationRevision);
});

test('pinned HTTP and loopback SMTP reproduce the admin email observations', () => {
	const output = execFileSync(process.execPath, [directory + 'source-probe.mjs'], { cwd: fileURLToPath(root), encoding: 'utf8' });
	assert.match(output, /20 fixed listening HTTP and SMTP cases matched/);
});
