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
const sha = value => createHash('sha256').update(value).digest('hex');
const directory = 'docs/superpowers/compatibility/role-audit/';
const evidence = JSON.parse(read(directory + 'evidence.json'));
const predecessor = JSON.parse(read(directory + 'predecessor.json'));

for (const [path, expected] of Object.entries(evidence.inspectedInputs)) {
	test(`Role audit measured input remains identifiable: ${path}`, () => {
		assert.equal(sha(projectParallelInput(path, read(path), expected)), expected);
	});
}

for (const [path, binding] of Object.entries(predecessor.files)) {
	test(`Role audit preserves historical inventory and rejects drift: ${path}`, () => {
		const current = read(path);
		const measured = projectParallelInput(path, current, binding.currentSha256);
		assert.equal(sha(measured), binding.currentSha256);
		const before = execFileSync('git', ['show', `${predecessor.baseRevision}:${path}`], { cwd: root, maxBuffer: 32 * 1024 * 1024 });
		assert.deepEqual(projectRecordedChanges([binding], measured, binding.previousSha256), before);
		assert.deepEqual(projectParallelInput(path, current, binding.previousSha256), before);
		const drift = Buffer.concat([current, Buffer.from('\n')]);
		assert.deepEqual(projectParallelInput(path, drift, binding.previousSha256), drift);
	});
}

test('Role audit proves only create/delete and keeps assignment blockers explicit', () => {
	const path = 'docs/superpowers/compatibility/backend-inventory/contracts.json';
	const catalog = JSON.parse(projectParallelInput(path, read(path), predecessor.files[path].currentSha256));
	assert.equal(evidence.issueComplete, false);
	assert.equal(evidence.upstreamFullServerMeasured, false);
	assert.equal(evidence.runtimeChanged, false);
	assert.deepEqual(evidence.verifiedIds, ['moderation-log-type:createRole', 'moderation-log-type:deleteRole']);
	for (const id of evidence.verifiedIds) {
		const row = catalog.contracts.find(item => item.id === id);
		assert.equal(row.status, 'verified');
		assert.equal(row.evidenceRevision, predecessor.implementationRevision);
		assert(row.verification.includes('packages/backend-next/test/integration/role-audit.test.ts'));
	}
	for (const id of ['moderation-log-type:assignRole', 'moderation-log-type:unassignRole']) {
		assert.equal(catalog.contracts.find(item => item.id === id).status, 'not_implemented');
		assert.equal(evidence.blockedIds[id].owner, 313);
	}
	for (const [path, hash] of Object.entries(evidence.artifacts)) assert.equal(sha(read(path)), hash);
});
