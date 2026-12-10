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

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const record = JSON.parse(read('docs/superpowers/compatibility/role/unassign-predecessor.json'));

for (const [path, binding] of Object.entries(record.files)) {
 test(`Role unassign preserves the exact predecessor and rejects unrecorded drift: ${path}`, () => {
  const current = read(path);
  const component = projectParallelInput(path, current, binding.currentSha256);
  assert.equal(sha(component), binding.currentSha256);
  const before = execFileSync('git', ['show', `${record.baseRevision}:${path}`], { cwd: root, maxBuffer: 32 * 1024 * 1024 });
  assert.deepEqual(projectRecordedChanges([binding], component, binding.previousSha256), before);
  assert.deepEqual(projectParallelInput(path, current, binding.previousSha256), before);
  const drift = Buffer.concat([current, Buffer.from('\n')]);
  assert.deepEqual(projectParallelInput(path, drift, binding.previousSha256), drift);
 });
}

test('unassign and its audit are verified while assignment and broad Role responsibilities remain incomplete', () => {
 const path = 'docs/superpowers/compatibility/backend-inventory/contracts.json';
 const catalog = JSON.parse(projectParallelInput(path, read(path), record.files[path].currentSha256));
 for (const id of ['api:admin/roles/unassign', 'moderation-log-type:unassignRole']) {
  const row = catalog.contracts.find(item => item.id === id);
  assert.equal(row.status, 'verified');
  assert.equal(row.evidenceRevision, record.implementationRevision);
  assert(row.implementation.includes('packages/backend-next/src/modules/role/unassign.ts'));
  assert(row.verification.includes('packages/backend-next/test/integration/role-unassign.test.ts'));
 }
 for (const id of ['api:admin/roles/assign', 'moderation-log-type:assignRole']) assert.equal(catalog.contracts.find(item => item.id === id).status, 'not_implemented');
 for (const id of ['entity:role_assignment', 'capability:roles']) assert.equal(catalog.contracts.find(item => item.id === id).status, 'partial');
});
