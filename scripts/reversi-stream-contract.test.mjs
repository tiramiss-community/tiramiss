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
const directory = 'docs/superpowers/compatibility/stream/reversi/';

test('game stream comparison binds pinned source and measured inputs', () => {
	const evidence = JSON.parse(read(directory + 'current-evidence.json'));
	assert.equal(evidence.upstreamCommit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(evidence.runtimeChanged, false);
	assert.equal(evidence.upstreamFullServerMeasured, false);
	for (const [path, expected] of Object.entries(evidence.inputSha256)) {
		assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
	}
});

test('game channel contracts remain verified and the shared drive responsibility can progress', () => {
	const { contracts } = JSON.parse(read('docs/superpowers/compatibility/backend-inventory/contracts.json'));
	for (const line of [368, 369]) {
		const row = contracts.find(row => row.id === `stream-channel:packages/backend/src/server/api/stream/Connection.ts:${line}`);
		assert.equal(row.status, 'verified');
		assert.ok(row.verification.includes('packages/backend-next/test/integration/reversi-stream.test.ts'));
	}
	assert.ok(['partial', 'verified'].includes(contracts.find(row => row.id === 'responsibility:stream-channels:25').status));
});

test('game stream comparison preserves historical shared bytes and rejects unrelated drift', () => {
	const predecessor = JSON.parse(read(directory + 'predecessor.json'));
	for (const [path, binding] of Object.entries(predecessor.files)) {
		const current = read(path);
		assert.equal(hash(projectParallelInput(path, current, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([current, Buffer.from('\n')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift, path);
	}
});
