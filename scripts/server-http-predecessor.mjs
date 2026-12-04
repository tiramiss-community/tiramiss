/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { projectParallelInput } from './parallel-inputs.mjs';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const record = JSON.parse(readFileSync(new URL('../docs/superpowers/compatibility/server-http/predecessor.json', import.meta.url)));
const adapterFiles = new Set([
	'packages/backend-next/src/http/activitypub-actor-api.ts',
	'packages/backend-next/src/http/activitypub-notes-api.ts',
]);

export function projectServerHttpAdapter(path, actual) {
	if (!adapterFiles.has(path)) {
		return actual;
	}
	const binding = record.files[path];
	const current = projectParallelInput(path, actual, binding.currentSha256);
	assert.equal(hash(current), binding.currentSha256, path.endsWith('activitypub-actor-api.ts') ? 'alias-key current source/test drift' : 'featured current input drift');
	return projectParallelInput(path, current, binding.previousSha256);
}
