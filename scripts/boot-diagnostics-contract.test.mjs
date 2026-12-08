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
const root = 'docs/superpowers/compatibility/boot-diagnostics/';

test('boot diagnostic source fixtures remain pinned to the upstream commit', () => {
	const observed = JSON.parse(read(root + 'source-observations.json'));
	assert.equal(observed.commit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(hash(read(root + 'source/master.ts.txt')), observed.sources['boot/master.ts']);
	assert.equal(hash(read(root + 'source/show-machine-info.ts.txt')), observed.sources['misc/show-machine-info.ts']);
	assert.equal(observed.cases.length, 5);
});

test('only the exact five-file bootstrap delta restores historical measured inputs', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/boot-diagnostics.json'));
	const bytes = read(descriptor.path);
	assert.equal(hash(bytes), descriptor.sha256);
	const revision = JSON.parse(bytes);
	assert.equal(revision.baseRevision, '43876fca667d36f63141dbf706298338355447a7');
	assert.deepEqual(Object.keys(revision.files), [
		'packages/backend-next/src/entrypoints/run-child.ts', 'packages/backend-next/src/entrypoints/supervisor.ts',
		'packages/backend-next/src/processes/supervisor.ts', 'packages/backend-next/src/platform/logger.ts',
		'packages/backend-next/test/processes/log-output.test.ts',
	]);
	for (const [path, binding] of Object.entries(revision.files)) {
		const actual = read(path);
		assert.equal(hash(projectParallelInput(path, actual, binding.currentSha256)), binding.currentSha256, path);
		assert.equal(hash(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([actual, Buffer.from('\n// unmeasured drift\n')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift, path);
	}
});
