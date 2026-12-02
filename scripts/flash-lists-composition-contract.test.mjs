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
const root = new URL('../', import.meta.url);
const path = 'packages/backend-next/test/unit/composition/http-app.test.ts';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
for (const record of ['shared-component', 'composition-with-favorites', 'composition-with-favorites-and-admin']) {
	test(`seven explicit Flash route expectations preserve immutable composition ${record}`, () => {
		const proof = JSON.parse(readFileSync(new URL(`docs/superpowers/compatibility/flash-lists/${record}.json`, root)));
		const entry = proof.files[path];
		let before = execFileSync('git', ['show', `${proof.baseline}:${path}`], { cwd: root });
		if (proof.predecessorPatches) {
			assert.equal(hash(before), proof.baselineSha256);
			for (const patch of [...proof.predecessorPatches].sort((a, b) => b.offset - a.offset)) {
				const previous = Buffer.from(patch.previous);
				assert.ok(Number.isInteger(patch.offset) && patch.offset >= 0 && patch.offset + previous.length <= before.length);
				assert.ok(before.subarray(patch.offset, patch.offset + previous.length).equals(previous));
				before = Buffer.concat([before.subarray(0, patch.offset), Buffer.from(patch.insert), before.subarray(patch.offset + previous.length)]);
			}
		}
		assert.equal(hash(before), entry.previousSha256);
		assert.equal(entry.patches.length, 1);
		assert.equal(entry.patches[0].previous, '');
		const patch = entry.patches[0];
		const routes = [...patch.insert.matchAll(/'([^']+)'/g)].map(match => match[1]);
		assert.deepEqual(routes, ['/api/flash/like', '/api/flash/unlike', '/api/flash/featured', '/api/flash/my', '/api/flash/my-likes', '/api/flash/search', '/api/users/flashs']);
		const after = Buffer.concat([before.subarray(0, patch.offset), Buffer.from(patch.insert), before.subarray(patch.offset)]);
		assert.equal(hash(after), entry.currentSha256);
		assert.equal(hash(projectParallelInput(path, after, entry.previousSha256)), entry.previousSha256);
		const drift = Buffer.concat([after, Buffer.from('\nunrecorded drift\n')]);
		assert.equal(projectParallelInput(path, drift, entry.previousSha256), drift);
	});
}
