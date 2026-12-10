/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
for (const name of ['shared-predecessor', 'stack-from-follow', 'stack-from-mute', 'stack-net-predecessor', 'formatting-predecessor']) {
	const record = JSON.parse(readFileSync(new URL(`../docs/superpowers/compatibility/channel-follow/${name}.json`, import.meta.url)));
	for (const [path, binding] of Object.entries(record.files)) {
		test(`channel follow ${name} preserves both component identities and rejects drift: ${path}`, () => {
			const current = readFileSync(new URL(`../${path}`, import.meta.url));
			assert.equal(hash(projectParallelInput(path, current, binding.currentSha256)), binding.currentSha256);
			assert.equal(hash(projectParallelInput(path, current, binding.previousSha256)), binding.previousSha256);
			const changed = Buffer.concat([current, Buffer.from('DRIFT')]);
			assert.deepEqual(projectParallelInput(path, changed, binding.previousSha256), changed);
		});
	}
}
