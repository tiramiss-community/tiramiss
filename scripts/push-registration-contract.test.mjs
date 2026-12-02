/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
const root=new URL('../',import.meta.url);
const directory='docs/superpowers/compatibility/push-registration/';
const observations=JSON.parse(readFileSync(new URL(directory+'observations.json',root)));
const corpus=readFileSync(new URL(directory+'corpus.json',root));
const hash=bytes => createHash('sha256').update(bytes).digest('hex');
test('Web Push registration fixture remains bound to the fixed source and complete input corpus',() => {
	assert.equal(observations.upstreamCommit,'8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(observations.corpusSha256,hash(corpus));
	assert.equal(new Set(observations.cases.map(row => row.id)).size,26);
	for(const row of observations.manifest) {
		assert.equal(hash(execFileSync('git',['show',`${observations.upstreamCommit}:${row.path}`],{ cwd: root })),row.sha256);
	}
	for(const operation of ['register','show-registration','update-registration']) {
		assert.deepEqual(observations.access[operation],{ requireCredential: true,secure: true });
	}
	assert.deepEqual(observations.access.unregister,{ requireCredential: false,secure: false });
	execFileSync(process.execPath,[new URL(directory+'source-probe.mjs',root).pathname,'--check'],{ cwd: root });
});

test('Web Push shared input records restore exact historical bytes and preserve unknown changes', async () => {
	const { projectParallelInput, projectRecordedChanges } = await import('./parallel-inputs.mjs');
	const component = JSON.parse(readFileSync(new URL(directory + 'shared-component.json', root)));
	assert.equal(Object.keys(component.files).length, 15);
	for (const [path, binding] of Object.entries(component.files)) {
		const actual = readFileSync(new URL(path, root));
		const own = projectParallelInput(path, actual, binding.currentSha256);
		assert.equal(hash(own), binding.currentSha256, path);
		const previous = projectRecordedChanges([binding], own, binding.previousSha256);
		assert.equal(hash(previous), binding.previousSha256, path);
		assert.deepEqual(previous, execFileSync('git', ['show', `${component.baseline}:${path}`], { cwd: root, maxBuffer: 16 * 1024 * 1024 }));
		const changed = Buffer.concat([actual, Buffer.from('\nunknown change\n')]);
		assert.deepEqual(projectParallelInput(path, changed, binding.previousSha256), changed, path);
	}
});
