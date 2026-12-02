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
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const directory = 'docs/superpowers/compatibility/promo/';

test('promo JSON stream regression binds the explicit fixture logger and real PostgreSQL measurement', () => {
	const receipt = JSON.parse(read(directory + 'probe-output-results.json'));
	for (const [path, expected] of Object.entries(receipt.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), expected)), expected, path);
	}
	assert.equal(receipt.run.exitCode, 0);
	assert.equal(receipt.run.passed, 21);
	try {
		const bytes = readFileSync(receipt.run.log);
		assert.equal(sha(bytes), receipt.run.logSha256);
		assert.ok(bytes.toString().includes('Tests  21 passed (21)'));
	} catch (error) {
		if (error.code !== 'ENOENT') {
			throw error;
		}
	}
});

test('only the exact promo fixture logger change restores the historical probe', () => {
	const record = JSON.parse(read(directory + 'probe-output-predecessor.json'));
	assert.deepEqual(Object.keys(record.files), [directory + 'source-probe.mjs']);
	for (const [path, binding] of Object.entries(record.files)) {
		const actual = read(path);
		assert.equal(sha(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256);
		const drift = Buffer.concat([actual, Buffer.from('\nunknown\n')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
	}
});
