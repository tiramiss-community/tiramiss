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
const record = JSON.parse(read('docs/superpowers/compatibility/role-crud/predecessor.json'));

for (const [path, binding] of Object.entries(record.files)) {
	test(`Role CRUD preserves its exact historical shared input and rejects drift: ${path}`, () => {
		const current = read(path);
		const before = execFileSync('git', ['show', `${record.baseRevision}:${path}`], { cwd: root, maxBuffer: 32 * 1024 * 1024 });
		const component = projectParallelInput(path, current, binding.currentSha256);
		assert.equal(sha(component), binding.currentSha256);
		assert.deepEqual(projectRecordedChanges([binding], component, binding.previousSha256), before);
		assert.deepEqual(projectParallelInput(path, current, binding.previousSha256), before);
		const drift = Buffer.concat([current, Buffer.from('\n')]);
		assert.deepEqual(projectParallelInput(path, drift, binding.previousSha256), drift);
	});
}

test('Role CRUD historical snapshot verifies its three APIs and keeps broad responsibilities partial', () => {
	const path = 'docs/superpowers/compatibility/backend-inventory/contracts.json';
	const catalog = JSON.parse(projectParallelInput(path, read(path), record.files[path].currentSha256));
	for (const operation of ['create', 'delete', 'list']) {
		const row = catalog.contracts.find(row => row.id === `api:admin/roles/${operation}`);
		assert.equal(row.status, 'verified');
		assert.equal(row.evidenceRevision, record.implementationRevision);
		assert(row.implementation.includes('packages/backend-next/src/modules/role/crud.ts'));
		assert(row.verification.includes('packages/backend-next/test/integration/role-crud.test.ts'));
	}
	for (const id of ['entity:role', 'responsibility:instance-moderation:13']) {
		assert.equal(catalog.contracts.find(row => row.id === id).status, 'partial');
	}
});

test('Role CRUD plus favorites route assertions preserve both exact merge orders and reject drift', () => {
	const companion = JSON.parse(read('docs/superpowers/compatibility/role-crud/with-favorites-654.json'));
	const favorites = JSON.parse(read('docs/superpowers/compatibility/favorites-list-bf8bf4.json'));
	const forward = (before, binding) => {
		let current = Buffer.from(before);
		assert.equal(sha(current), binding.previousSha256);
		for (const patch of binding.patches) {
			const previous = Buffer.from(patch.previous);
			assert.deepEqual(current.subarray(patch.offset, patch.offset + previous.length), previous);
			current = Buffer.concat([current.subarray(0, patch.offset), Buffer.from(patch.insert), current.subarray(patch.offset + previous.length)]);
		}
		assert.equal(sha(current), binding.currentSha256);
		return current;
	};
	for (const [path, binding] of Object.entries(companion.files)) {
		const baseline = execFileSync('git', ['show', `${favorites.baseline}:${path}`], { cwd: root });
		const before = forward(baseline, favorites.files[path]);
		assert.deepEqual(projectRecordedChanges([favorites.files[path]], before, favorites.files[path].previousSha256), baseline);
		const combined = forward(before, binding);
		assert.deepEqual(projectParallelInput(path, combined, binding.previousSha256), before);
		const component = projectParallelInput(path, read(path), record.files[path].currentSha256);
		assert.equal(sha(component), record.files[path].currentSha256);
		assert.deepEqual(projectParallelInput(path, combined, record.files[path].currentSha256), component);
		const drift = Buffer.concat([combined, Buffer.from('\n')]);
		assert.deepEqual(projectParallelInput(path, drift, binding.previousSha256), drift);
	}
});
