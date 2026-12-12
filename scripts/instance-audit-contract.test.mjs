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
const directory = 'docs/superpowers/compatibility/instance-audit/';
const evidence = JSON.parse(read(directory + 'evidence.json'));
const predecessor = JSON.parse(read(directory + 'predecessor.json'));

for (const [path, expected] of Object.entries(evidence.inspectedInputs)) {
	test(`Instance audit measured input remains identifiable: ${path}`, () => {
		assert.equal(sha(projectParallelInput(path, read(path), expected)), expected);
	});
}

for (const [path, binding] of Object.entries(predecessor.files)) {
	test(`Instance audit preserves historical inventory and rejects drift: ${path}`, () => {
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

test('Instance audit verifies three remote operations and retains SystemWebhook blockers', () => {
	const path = 'docs/superpowers/compatibility/backend-inventory/contracts.json';
	const catalog = JSON.parse(projectParallelInput(path, read(path), predecessor.files[path].currentSha256));
	assert.equal(evidence.issue, 551);
	assert.equal(evidence.issueComplete, false);
	assert.equal(evidence.upstreamFullServerMeasured, false);
	assert.equal(evidence.runtimeChanged, false);
	assert.deepEqual(evidence.verifiedIds, ['moderation-log-type:suspendRemoteInstance', 'moderation-log-type:unsuspendRemoteInstance', 'moderation-log-type:updateRemoteInstanceNote']);
	for (const id of evidence.verifiedIds) {
		const row = catalog.contracts.find(item => item.id === id);
		assert.equal(row.status, 'verified');
		assert.equal(row.evidenceRevision, predecessor.implementationRevision);
		assert(row.verification.includes('packages/backend-next/test/integration/instance-audit.test.ts'));
	}
	for (const id of ['moderation-log-type:createSystemWebhook', 'moderation-log-type:updateSystemWebhook', 'moderation-log-type:deleteSystemWebhook']) {
		assert.equal(catalog.contracts.find(item => item.id === id).status, 'not_implemented');
		assert.equal(evidence.blockedIds[id].owner, 350);
	}
	for (const [path, expected] of Object.entries(evidence.artifacts)) {
		assert.equal(sha(read(path)), expected);
	}
});

const combined = JSON.parse(read('docs/superpowers/compatibility/system-webhook/audit-551-evidence.json'));
const combinedPredecessor = JSON.parse(read('docs/superpowers/compatibility/system-webhook/audit-551-predecessor.json'));

test('The combined #551 proof resolves the six audit rows and preserves the earlier snapshot', () => {
	assert.equal(combined.issue, 551);
	assert.equal(combined.parent, 194);
	assert.deepEqual(combined.verifiedIds.toSorted(), [...evidence.verifiedIds, ...Object.keys(evidence.blockedIds)].toSorted());
	assert.equal(combined.runtimeChanged, false);
	assert.equal(combined.upstreamFullServerMeasured, false);
	for (const [path, expected] of Object.entries(combined.inspectedInputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), expected)), expected, path);
	}

	for (const name of ['contracts', 'audit-items']) {
		const path = `docs/superpowers/compatibility/backend-inventory/${name}.json`;
		const binding = combinedPredecessor.files[path];
		const measured = projectParallelInput(path, read(path), binding.currentSha256);
		assert.equal(sha(measured), binding.currentSha256);
		const catalog = JSON.parse(measured);
		const rows = catalog.contracts ?? catalog.items;
		for (const id of combined.verifiedIds) {
			const row = rows.find(item => item.id === id);
			assert.equal(row.status, 'verified', id);
			if (Object.hasOwn(evidence.blockedIds, id)) {
				assert.equal(row.evidenceRevision, combinedPredecessor.verificationRevision);
				assert(row.verification.includes('packages/backend-next/test/integration/system-webhook-admin.test.ts'));
			}
		}
	}

	for (const [path, binding] of Object.entries(combinedPredecessor.files)) {
		const before = execFileSync('git', ['show', `${combinedPredecessor.baseRevision}:${path}`], { cwd: root, maxBuffer: 32 * 1024 * 1024 });
		assert.deepEqual(projectParallelInput(path, read(path), binding.previousSha256), before);
	}
});
