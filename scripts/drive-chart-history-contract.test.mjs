/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const record = JSON.parse(readFileSync(new URL('../docs/superpowers/compatibility/drive-charts/compatibility-predecessor.json', import.meta.url)));
for (const [path, binding] of Object.entries(record.files)) {
	test(`Drive history addition preserves only its exact historical input: ${path}`, () => {
		const bytes = readFileSync(new URL('../' + path, import.meta.url));
		assert.equal(sha(projectParallelInput(path, bytes, binding.previousSha256)), binding.previousSha256);
		const changed = Buffer.concat([bytes, Buffer.from('\n')]);
		assert.equal(projectParallelInput(path, changed, binding.previousSha256), changed);
	});
}
