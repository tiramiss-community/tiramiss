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
const directory = 'docs/superpowers/compatibility/daily-cleanup/';

test('daily cleanup literal source fixtures retain pinned byte hashes', () => {
 const root = 'packages/backend-next/test/fixtures/daily-cleanup/';
 const manifest = JSON.parse(read(root + 'manifest.json'));
 assert.equal(manifest.repository, 'misskey-dev/misskey');
 assert.equal(manifest.commit, '8e07cf085adf7009583d234a208e30436f020e26');
 for (const entry of Object.values(manifest.files)) assert.equal(hash(read(root + entry.fixture)), entry.sha256);
});

test('daily cleanup measurements bind exact runtime inputs and successful real dependency logs', () => {
 const receipt = JSON.parse(read(directory + 'verification.json'));
 assert.equal(receipt.implementationRevision, '0ca5594a6cd9bc309a58deea3621b5032a2b6883');
 assert.equal(receipt.upstreamFullServerMeasured, false);
 for (const [path, expected] of Object.entries(receipt.inputSha256)) assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
 assert.deepEqual(receipt.runs.filter(row => row.testCount !== null).map(row => row.testCount), [89, 48, 3]);
 for (const run of receipt.runs) {
  assert.equal(run.status, 'PASS'); assert.equal(run.exitCode, 0);
  const log = read(run.log); assert.equal(hash(log), run.logSha256);
  if (run.testCount !== null) assert.match(log.toString(), new RegExp(`Tests\\s+${run.testCount} passed`));
 }
});

test('daily cleanup preserves exact historical inputs without accepting later drift', () => {
 const record = JSON.parse(read(directory + 'predecessor.json'));
 for (const [path, binding] of Object.entries(record.files)) {
  const current = projectParallelInput(path, read(path), binding.currentSha256);
  assert.equal(hash(current), binding.currentSha256, path);
  assert.equal(hash(projectParallelInput(path, current, binding.previousSha256)), binding.previousSha256, path);
  const drift = Buffer.concat([current, Buffer.from('unrecorded drift')]);
  assert.equal(projectParallelInput(path, drift, binding.previousSha256), drift, path);
 }
});

test('daily cleanup worker composition followup binds test-only corrections and drain checks', () => {
 const receipt = JSON.parse(read(directory + 'composition-followup.json'));
 assert.equal(receipt.runtimeChanged, false);
 for (const [path, expected] of Object.entries(receipt.inputSha256)) assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
 assert.deepEqual(receipt.runs.map(row => row.testCount), [45, null]);
 for (const run of receipt.runs) {
  assert.equal(run.status, 'PASS'); assert.equal(run.exitCode, 0);
  const bytes = read(run.log); assert.equal(hash(bytes), run.logSha256);
  if (run.testCount !== null) assert.match(bytes.toString(), /Tests\s+45 passed/);
 }
});

test('daily cleanup startup process followup observes all opened workers closing', () => {
 const receipt = JSON.parse(read(directory + 'process-followup.json'));
 assert.equal(receipt.runtimeChanged, false);
 assert.equal(receipt.status, 'PASS'); assert.equal(receipt.exitCode, 0); assert.equal(receipt.testCount, 21);
 for (const [path, expected] of Object.entries(receipt.inputSha256)) assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
 const bytes = read(receipt.log); assert.equal(hash(bytes), receipt.logSha256);
 assert.match(bytes.toString(), /Tests\s+21 passed/);
});
