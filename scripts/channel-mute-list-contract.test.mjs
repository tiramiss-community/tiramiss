/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const directory = 'docs/superpowers/compatibility/channel-mute-list/';
const verification = JSON.parse(read(directory + 'verification.json'));
const predecessor = JSON.parse(read(directory + 'shared-predecessor.json'));
const closure = JSON.parse(read(directory + 'closure-verification.json'));
const closurePredecessor = JSON.parse(read(directory + 'closure-predecessor.json'));

test('active Channel mute list measured inputs remain exact', () => {
	for (const [path, expected] of Object.entries(verification.inputs)) {
		assert.equal(hash(projectParallelInput(path, read(path), expected)), expected, path);
	}
	assert.equal(verification.productReleaseApproved, false);
});

test('new endpoint and Channel packer fixtures retain fixed upstream source bytes', () => {
	for (const [name, path] of [
		['list', 'packages/backend/src/server/api/endpoints/channels/mute/list.ts'],
		['ChannelEntityService', 'packages/backend/src/core/entities/ChannelEntityService.ts'],
	]) {
		assert.deepEqual(read(`packages/backend-next/test/fixtures/channel-mute/${name}.ts.txt`), execFileSync('git', ['show', `${verification.upstreamCommit}:${path}`]));
	}
});

for (const [path, binding] of [...Object.entries(predecessor.files), ...Object.entries(closurePredecessor.files)]) {
	test(`Channel mute list shared input retains exact history and rejects drift: ${path}`, () => {
		const current = read(path);
		assert.equal(hash(projectParallelInput(path, current, binding.currentSha256)), binding.currentSha256);
		assert.equal(hash(projectParallelInput(path, current, binding.previousSha256)), binding.previousSha256);
		const changed = Buffer.concat([current, Buffer.from('DRIFT')]);
		assert.deepEqual(projectParallelInput(path, changed, binding.previousSha256), changed);
	});
}

test('combined accepted mute contracts retain measured inputs and leave parent domains incomplete', () => {
	for (const [path, expected] of Object.entries(closure.inputs)) {
		assert.equal(hash(read(path)), expected, path);
	}
	const catalog = JSON.parse(read('docs/superpowers/compatibility/backend-inventory/contracts.json'));
	for (const id of ['api:channels/mute/create', 'api:channels/mute/delete', 'api:channels/mute/list', 'entity:channel_muting', 'service:ChannelMutingService', ...[18, 19, 20].map(n => `responsibility:notifications-events-misc-domains:${n}`)]) {
		const row = catalog.contracts.find(contract => contract.id === id);
		assert.equal(row.status, 'verified');
		assert.equal(row.evidenceRevision, closure.runtimeRevision);
		assert.ok(row.verification.includes('packages/backend-next/test/integration/channel-mute-list.test.ts'));
		assert.match(row.note, /#187\/#114 remain incomplete/);
	}
	assert.equal(closure.productReleaseApproved, false);
});
