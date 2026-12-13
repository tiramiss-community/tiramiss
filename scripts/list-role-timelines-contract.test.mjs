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
const read = path => readFileSync(new URL(path, root));
const digest = contents => createHash('sha256').update(contents).digest('hex');

test('list and Role timeline comparison uses pinned source and measured product inputs', () => {
	const evidence = JSON.parse(read('docs/superpowers/compatibility/list-role-timelines/evidence.json'));
	for (const [path, expected] of Object.entries(evidence.sourceChecks)) {
		const source = execFileSync('git', ['show', `${evidence.upstreamCommit}:${path}`], { cwd: root });
		assert.equal(digest(source), expected, path);
	}
	for (const [path, expected] of Object.entries(evidence.inputs)) {
		assert.equal(digest(projectParallelInput(path, read(path), expected)), expected, path);
	}
	const { contracts } = JSON.parse(read('docs/superpowers/compatibility/backend-inventory/contracts.json'));
	const byId = new Map(contracts.map(row => [row.id, row]));
	for (const [id, status] of Object.entries(evidence.statuses)) {
		assert.equal(byId.get(id)?.status, status, id);
		assert.equal(byId.get(id)?.evidenceRevision, evidence.implementationRevision, id);
	}
});
