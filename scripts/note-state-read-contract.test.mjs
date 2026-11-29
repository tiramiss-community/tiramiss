/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput, projectRecordedChanges } from './parallel-inputs.mjs';

const directory = new URL('../docs/superpowers/compatibility/note-state-read/', import.meta.url);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('note state/delta expectations reproduce the pinned Git source and corpus', () => {
	execFileSync(process.execPath, [new URL('source-probe.mjs', directory).pathname, '--check'], { stdio: 'pipe' });
	const observed = JSON.parse(readFileSync(new URL('observations.json', directory)));
	assert.equal(observed.corpusSha256, hash(readFileSync(new URL('corpus.json', directory))));
});

const predecessor = JSON.parse(readFileSync(new URL('compatibility-predecessor.json', directory)));
for (const [path, binding] of Object.entries(predecessor.files)) {
	test(`note state/delta preserves the measured predecessor: ${path}`, () => {
		const bytes = readFileSync(new URL('../' + path, import.meta.url));
		const component = projectParallelInput(path, bytes, binding.currentSha256);
		assert.equal(hash(component), binding.currentSha256);
		const previous = execFileSync('git', ['show', `${predecessor.baseline}:${path}`], { cwd: new URL('../', import.meta.url), maxBuffer: 16 * 1024 * 1024 });
		assert.deepEqual(projectRecordedChanges([binding], component, binding.previousSha256), previous);
		assert.deepEqual(projectParallelInput(path, bytes, binding.previousSha256), previous);
		const drift = Buffer.concat([bytes, Buffer.from('\n')]);
		assert.deepEqual(projectParallelInput(path, drift, binding.previousSha256), drift);
	});
}

// Inventory totals and unrelated rows are not runtime measurement inputs.
test('inventory retains the two owned note read contracts and their concrete evidence', () => {
	const catalog = JSON.parse(readFileSync(new URL('../docs/superpowers/compatibility/backend-inventory/contracts.json', import.meta.url)));
	for (const id of ['api:notes/state', 'api:notes/show-partial-bulk']) {
		const row = catalog.contracts.find(entry => entry.id === id);
		assert.equal(row.status, 'verified');
		assert.ok(row.implementation.includes('packages/backend-next/src/modules/note-state-read/public.ts'));
		assert.ok(row.verification.includes('packages/backend-next/test/integration/note-state-read.test.ts'));
	}
});
