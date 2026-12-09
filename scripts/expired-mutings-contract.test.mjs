/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { projectParallelInput } from './parallel-inputs.mjs';
const read = path => readFileSync(new URL('../' + path, import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const descriptor = JSON.parse(read('scripts/compatibility-inputs/expired-mutings-wiring.json'));
const raw = read(descriptor.path);
assert.equal(sha(raw), descriptor.sha256);
for (const [path, binding] of Object.entries(JSON.parse(raw).files)) {
	test(`expiry wiring preserves measured history and rejects unknown drift: ${path}`, () => {
		const bytes = read(path);
		assert.equal(sha(projectParallelInput(path, bytes, binding.previousSha256)), binding.previousSha256);
		assert.equal(sha(projectParallelInput(path, bytes, binding.currentSha256)), binding.currentSha256);
		const changed = Buffer.concat([bytes, Buffer.from('\nunknown expiry drift\n')]);
		assert.deepEqual(projectParallelInput(path, changed, binding.previousSha256), changed);
	});
}
test('expiry source is the complete pinned upstream processor', () => {
	assert.equal(sha(read('packages/backend-next/test/fixtures/expired-mutings/processor.ts.txt')), '639d06459fc72bd0b6831c90cda328749345d313e9fbc92166a37ae7ede47c94');
});
test('expiry receipt binds real test inputs and shipped successful logs', () => {
	const receipt = JSON.parse(read('docs/superpowers/compatibility/expired-mutings/results.json'));
	assert.equal(receipt.fullUpstreamServerCompared, false);
	for (const [path, hash] of Object.entries(receipt.inputs)) {
		const bytes = read(path);
		assert.equal(sha(projectParallelInput(path, bytes, hash)), hash, path);
		const drift = Buffer.concat([bytes, Buffer.from('\nunknown expiry receipt drift\n')]);
		assert.notEqual(sha(projectParallelInput(path, drift, hash)), hash, path);
	}
	for (const run of receipt.runs) {
		assert.equal(run.exitCode, 0);
		assert.equal(sha(read(run.log)), run.sha256, run.name);
	}
});
test('startup resource-double followup preserves exact history and rejects further drift', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/expired-mutings-startup.json'));
	const raw = read(descriptor.path);
	assert.equal(sha(raw), descriptor.sha256);
	for (const [path, binding] of Object.entries(JSON.parse(raw).files)) {
		const bytes = read(path);
		assert.equal(sha(projectParallelInput(path, bytes, binding.previousSha256)), binding.previousSha256);
		assert.equal(sha(projectParallelInput(path, bytes, binding.currentSha256)), binding.currentSha256);
		const drift = Buffer.concat([bytes, Buffer.from('\nunknown startup fixture drift\n')]);
		assert.notEqual(sha(projectParallelInput(path, drift, binding.previousSha256)), binding.previousSha256);
	}
});
test('scheduler roster followup preserves the exact measured cleanup test and rejects further drift', () => {
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/expired-mutings-scheduler.json'));
	const raw = read(descriptor.path);
	assert.equal(sha(raw), descriptor.sha256);
	for (const [path, binding] of Object.entries(JSON.parse(raw).files)) {
		const bytes = read(path);
		assert.equal(sha(projectParallelInput(path, bytes, binding.previousSha256)), binding.previousSha256);
		const drift = Buffer.concat([bytes, Buffer.from('\nunknown scheduler fixture drift\n')]);
		assert.notEqual(sha(projectParallelInput(path, drift, binding.previousSha256)), binding.previousSha256);
	}
});
