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
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('only the exact stdout shutdown changes restore their unchanged historical predecessors', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/log-output.json'));
	assert.equal(hash(read(descriptor.path)), descriptor.sha256);
	const record = JSON.parse(read(descriptor.path));
	assert.equal(record.issue, 578);
	assert.equal(record.baseRevision, '6a48ed83ffadea4afc383a4397d94c0556528cfd');
	assert.deepEqual(Object.keys(record.files).sort(), [
		'packages/backend-next/src/entrypoints/run-child.ts',
		'packages/backend-next/src/entrypoints/supervisor.ts',
		'packages/backend-next/src/processes/supervisor.ts',
		'packages/backend-next/test/unit/supervisor.test.ts',
	]);
	for (const [path, binding] of Object.entries(record.files)) {
		const actual = read(path);
		assert.equal(hash(projectParallelInput(path, actual, binding.currentSha256)), binding.currentSha256, path);
		assert.equal(hash(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([actual, Buffer.from('\nunknown drift')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
	}
});
