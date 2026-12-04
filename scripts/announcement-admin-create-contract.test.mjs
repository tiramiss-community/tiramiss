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
const directory = 'docs/superpowers/compatibility/announcement-admin-create/';
const evidence = JSON.parse(read(directory + 'current-evidence.json'));

test('announcement create receipts bind exact inputs and measured validation logs', () => {
	for (const [path, expected] of Object.entries(evidence.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), expected)), expected, path);
	}
	for (const run of evidence.runs) {
		assert.equal(run.result, 'PASS');
		assert.equal(sha(read(run.log)), run.sha256, run.name);
	}
});

test('announcement create historical shared inputs restore exact predecessor bytes and reject drift', () => {
	const record = JSON.parse(read(directory + 'predecessor.json'));
	for (const [path, binding] of Object.entries(record.files)) {
		assert.equal(sha(projectParallelInput(path, read(path), binding.previousSha256)), binding.previousSha256, path);
		assert.notEqual(sha(projectParallelInput(path, Buffer.concat([read(path), Buffer.from('DRIFT')]), binding.previousSha256)), binding.previousSha256, path);
	}
});

test('announcement create completion retains existing update/delete/list evidence and parent scope', () => {
	const path = 'docs/superpowers/compatibility/backend-inventory/contracts.json';
	const { contracts } = JSON.parse(projectParallelInput(path, read(path), evidence.inputs[path]));
	for (const id of ['api:admin/announcements/create', 'moderation-log-type:createGlobalAnnouncement', 'moderation-log-type:createUserAnnouncement', 'stream-event:Broadcast.announcementCreated', 'stream-event:MainEvent.announcementCreated', 'responsibility:instance-moderation:34', 'responsibility:instance-moderation:35']) {
		const row = contracts.find(row => row.id === id);
		assert.equal(row.status, 'verified');
		assert.equal(row.evidenceRevision, evidence.runtimeRevision);
	}
	for (const name of ['update', 'delete', 'list']) {
		assert.equal(contracts.find(row => row.id === `api:admin/announcements/${name}`).status, 'verified');
	}
	assert.equal(evidence.upstreamFullServerMeasured, false);
});

test('announcement create executes immutable pinned fixtures including repository, pack and stream methods', t => {
	const fixtureDirectory = 'packages/backend-next/test/fixtures/announcement-admin-create/';
	const manifest = JSON.parse(read(fixtureDirectory + 'manifest.json'));
	assert.equal(manifest.upstreamCommit, evidence.upstreamCommit);
	for (const [name, entry] of Object.entries(manifest.files)) {
		assert.equal(sha(read(fixtureDirectory + entry.fixture)), entry.sha256, name);
	}
	if (spawnSync('git', ['cat-file', '-e', `${manifest.upstreamCommit}^{commit}`], { cwd: root }).status !== 0) {
		assert.equal(execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: root, encoding: 'utf8' }).trim(), 'true');
		t.skip('shallow checkout lacks immutable source; fixture hashes remain checked');
		return;
	}
	for (const [name, entry] of Object.entries(manifest.files)) {
		assert.equal(sha(execFileSync('git', ['show', `${manifest.upstreamCommit}:${entry.source}`], { cwd: root })), entry.sha256, name);
		assert.equal(execFileSync('git', ['rev-parse', `${manifest.upstreamCommit}:${entry.source}`], { cwd: root, encoding: 'utf8' }).trim(), entry.blob, name);
	}
});
