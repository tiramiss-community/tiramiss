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
const record = JSON.parse(read('docs/superpowers/compatibility/drive-charts/inventory-predecessor.json'));
for (const [path, binding] of Object.entries(record.files)) {
	test(`Drive partial inventory preserves only its exact historical input: ${path}`, () => {
		const bytes = read(path);
		assert.equal(sha(projectParallelInput(path, bytes, binding.previousSha256)), binding.previousSha256);
		const changed = Buffer.concat([bytes, Buffer.from('\n')]);
		assert.equal(projectParallelInput(path, changed, binding.previousSha256), changed);
	});
}

test('Drive history read keeps both chart producers and the owning issue partial at the reviewed runtime revision', () => {
	const path = 'docs/superpowers/compatibility/backend-inventory/contracts.json';
	const binding = record.files[path];
	const recorded = projectParallelInput(path, read(path), binding.currentSha256);
	assert.equal(sha(recorded), binding.currentSha256);
	const contracts = JSON.parse(recorded).contracts;
	for (const id of ['api:charts/drive', 'api:charts/user/drive', 'chart:drive', 'chart:per-user-drive']) {
		const row = contracts.find(row => row.id === id);
		assert.equal(row.status, 'partial');
		assert.equal(row.evidenceRevision, '4566812367a1fadf155a24013d43cf75926f59b4');
		assert.match(row.note, /更新・resync/);
	}
});
