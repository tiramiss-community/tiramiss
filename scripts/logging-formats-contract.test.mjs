/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';

const root = 'docs/superpowers/compatibility/logging-formats/';
const read = path => readFileSync(new URL('../' + path, import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('fixed logging format methods reproduce the captured outputs without upstream Git', () => {
	const actual = execFileSync(process.execPath, [root + 'reference-formats.cjs', '--fixtures'], { cwd: new URL('../', import.meta.url), env: { ...process.env, TZ: 'UTC' } });
	assert.deepEqual(actual, read(root + 'source-observations.json'));
	const source = JSON.parse(actual);
	assert.equal(source.commit, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(source.selections.length, 9);
	assert.equal(source.pretty.length, 8);
	for (const [path, digest] of Object.entries(source.sources)) {
		assert.equal(hash(read(root + 'source/' + path.split('/').at(-1) + '.txt')), digest);
	}
});

test('explicit logging formats retain scoped successful runtime measurements', () => {
	const receipt = JSON.parse(read(root + 'verification.json'));
	assert.equal(receipt.issueComplete, false);
	assert.equal(receipt.upstreamFullServerMeasured, false);
	assert.equal(receipt.productReleaseApproved, false);
	for (const [path, expected] of Object.entries(receipt.inputSha256)) {
		assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
	}
	assert.ok(receipt.runs.some(run => run.name === 'process' && run.testCount === 6));
	for (const run of receipt.runs) {
		assert.equal(run.exitCode, 0);
		const log = read(run.log);
		assert.equal(hash(log), run.logSha256);
		if (run.testCount != null) {
			assert.match(log.toString(), new RegExp(`Tests\\s+${run.testCount} passed`));
		}
	}
});

test('only the two exact format changes restore their historical input bytes', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/logging-formats.json'));
	assert.equal(hash(read(descriptor.path)), descriptor.sha256);
	const record = JSON.parse(read(descriptor.path));
	assert.equal(record.baseline, '599afd50bf');
	assert.deepEqual(Object.keys(record.files), ['packages/backend-next/src/config/logging.ts', 'packages/backend-next/src/platform/logger.ts']);
	for (const [path, binding] of Object.entries(record.files)) {
		const actual = read(path);
		assert.equal(hash(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([actual, Buffer.from('\nunknown drift')]);
		assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift);
	}
});
