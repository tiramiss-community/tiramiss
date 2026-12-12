/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';
const root = new URL('../', import.meta.url);
const directory = 'docs/superpowers/compatibility/gallery-lists/';
const read = path => readFileSync(new URL(path, root));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
test('Gallery list executable oracle binds all twelve fixed source fixtures', () => {
 const base = 'packages/backend-next/test/fixtures/gallery-lists/';
 const manifest = JSON.parse(read(base+'manifest.json'));
 assert.equal(manifest.upstreamCommit,'8e07cf085adf7009583d234a208e30436f020e26');
 assert.equal(Object.keys(manifest.files).length,12);
 for (const entry of Object.values(manifest.files)) assert.equal(hash(read(base+entry.fixture)),entry.sha256);
});
test('Gallery shared changes preserve historical measured inputs and refuse unknown edits', () => {
 for (const name of ['shared-component', 'inventory-component', 'review-component']) {
 const component = JSON.parse(read(directory+name+'.json'));
 for (const [path,binding] of Object.entries(component.files)) {
  assert.equal(hash(projectParallelInput(path,read(path),binding.previousSha256)),binding.previousSha256,path);
  assert.equal(hash(projectParallelInput(path,read(path),binding.currentSha256)),binding.currentSha256,path);
  const drift=Buffer.concat([read(path),Buffer.from('\nunknown drift\n')]);
  assert.equal(projectParallelInput(path,drift,binding.previousSha256),drift);
 }
 }
});
test('Gallery list receipt binds successful executions and exact product inputs', () => {
 const receipt=JSON.parse(read(directory+'verification.json'));
 assert.equal(receipt.upstreamFullServerMeasured,false);
 assert.equal(receipt.integrationTests,24);
 assert.equal(receipt.unitTests,56);
 for (const [path,digest] of Object.entries(receipt.inputs)) assert.equal(hash(projectParallelInput(path,read(path),digest)),digest,path);
 for (const run of receipt.runs) { assert.equal(run.exitCode,0,run.name); assert.equal(hash(read(run.log)),run.logSha256,run.name); }
});

test('Gallery review followup binds scoped revalidation without relabeling prior measurements', () => {
 const receipt=JSON.parse(read(directory+'review-verification.json'));
 assert.equal(receipt.upstreamFullServerMeasured,false);
 assert.equal(receipt.integrationTests,13);
 assert.equal(receipt.unitTests,29);
 for (const [path,digest] of Object.entries(receipt.inputs)) assert.equal(hash(projectParallelInput(path,read(path),digest)),digest,path);
 for (const run of receipt.runs) { assert.equal(run.exitCode,0,run.name); assert.equal(hash(read(run.log)),run.logSha256,run.name); }
});
