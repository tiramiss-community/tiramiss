/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const directory = 'docs/superpowers/compatibility/announcement-admin-delete/';
const evidence = JSON.parse(read(directory + 'current-evidence.json'));

test('announcement delete runtime/source inputs and actual validation logs retain their recorded hashes', () => {
	for (const [path, expected] of Object.entries(evidence.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), expected)), expected, path);
	}
	for (const run of evidence.runs) {
		assert.equal(run.result, 'PASS');
		assert.equal(sha(read(run.log)), run.sha256, run.name);
	}
});

test('announcement delete shared-input changes restore exact parents and reject unrelated drift', () => {
	const record = JSON.parse(read(directory + 'predecessor.json'));
	for (const [path, binding] of Object.entries(record.files)) {
		const actual = read(path);
		assert.equal(sha(projectParallelInput(path, actual, binding.previousSha256)), binding.previousSha256, path);
		const drift = Buffer.concat([actual, Buffer.from('\nUNRECORDED_DRIFT\n')]);
		assert.notEqual(sha(projectParallelInput(path, drift, binding.previousSha256)), binding.previousSha256, path);
	}
});

test('recorded announcement delete snapshot preserves its bounded scope', () => {
	const path = 'docs/superpowers/compatibility/backend-inventory/contracts.json';
	const { contracts } = JSON.parse(projectParallelInput(path, read(path), evidence.inputs[path]));
	for (const id of ['api:admin/announcements/delete', 'moderation-log-type:deleteGlobalAnnouncement', 'moderation-log-type:deleteUserAnnouncement']) {
		const row = contracts.find(row => row.id === id);
		assert.equal(row.status, 'verified');
		assert.equal(row.evidenceRevision, evidence.runtimeRevision);
	}
	assert.equal(contracts.find(row => row.id === 'queue-producer:clearAnnouncementArchive').status, 'partial');
	for (const id of ['api:admin/announcements/create', 'api:admin/announcements/update']) {
		assert.equal(contracts.find(row => row.id === id).status, 'not_implemented');
	}
});

test('announcement delete fixtures retain literal immutable upstream bytes when history is present', t => {
	const fixtureDirectory = 'packages/backend-next/test/fixtures/announcement-admin-delete/';
	const manifest = JSON.parse(read(fixtureDirectory + 'manifest.json'));
	assert.equal(manifest.upstreamCommit, evidence.upstreamCommit);
	if (spawnSync('git', ['cat-file', '-e', `${manifest.upstreamCommit}^{commit}`], { cwd: root }).status !== 0) {
		assert.equal(execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: root, encoding: 'utf8' }).trim(), 'true');
		t.skip('shallow checkout lacks immutable source; fixture hashes remain checked');
		return;
	}
	for (const [name, entry] of Object.entries(manifest.files)) {
		const source = execFileSync('git', ['show', `${manifest.upstreamCommit}:${entry.source}`], { cwd: root });
		assert.equal(sha(source), entry.sha256, name);
		assert.equal(sha(read(`${fixtureDirectory}${name}.ts.txt`)), entry.sha256, name);
		assert.equal(execFileSync('git', ['rev-parse', `${manifest.upstreamCommit}:${entry.source}`], { cwd: root, encoding: 'utf8' }).trim(), entry.blob, name);
	}
});
