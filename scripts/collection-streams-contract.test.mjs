/*
* SPDX-FileCopyrightText: syuilo and misskey-project
* SPDX-License-Identifier: AGPL-3.0-only
*/
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectParallelInput } from './parallel-inputs.mjs';
const read = path => readFileSync(new URL('../' + path, import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
test('collection stream shared edits restore the exact predecessor and reject unrelated drift', () => {
	const cumulative = JSON.parse(read('docs/superpowers/compatibility/stream/collections/cumulative-predecessor.json'));
	const records = ['predecessor', 'review-predecessor', 'web-predecessor'].map(name => JSON.parse(read(`docs/superpowers/compatibility/stream/collections/${name}.json`)));
	for (const record of records) {
		for (const [path, binding] of Object.entries(record.files)) {
			const bytes = read(path);
			const component = cumulative.files[path];
			const measured = component ? projectParallelInput(path, bytes, component.currentSha256) : bytes;
			if (component) {
				assert.equal(sha(measured), component.currentSha256, path);
			}
			assert.equal(sha(projectParallelInput(path, measured, binding.previousSha256)), binding.previousSha256, path);
			const drift = Buffer.concat([bytes, Buffer.from('DRIFT')]);
			assert.deepEqual(projectParallelInput(path, drift, binding.previousSha256), drift, path);
		}
	}
});
