/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';
import { validateActorEmojiCacheEvidence } from './actor-emoji-cache-evidence.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url));

test('selection readers preserve archived actor bytes and reject prior, partial and unrelated adapter inputs', () => {
	const path = 'packages/backend-next/src/platform/database/streaming.ts';
	const current = read(path).toString();
	const imports = 'MiAntenna, MiRole, MiUserList, MiUserListMembership, ';
	const selection = [
		'\t\tselection: {',
		'\t\t\townsList: (id: string, userId: string) => manager.getRepository(MiUserList).existsBy({ id, userId }),',
		'\t\t\tasync listMemberships(id: string) {',
		"\t\t\t\t// Match upstream's projection: withReplies is absent even when enabled in storage.",
		'\t\t\t\tconst members = await manager.getRepository(MiUserListMembership).find({ where: { userListId: id }, select: { userId: true } });',
		'\t\t\t\treturn new Map(members.map(member => [member.userId, { withReplies: member.withReplies }]));',
		'\t\t\t},',
		'\t\t\troleAvailable: (id: string) => manager.getRepository(MiRole).existsBy({ id, isPublic: true, isExplorable: true }),',
		'\t\t\townsAntenna: (id: string, userId: string) => manager.getRepository(MiAntenna).existsBy({ id, userId }),',
		'\t\t},',
		'',
	].join('\n');
	assert(current.includes(imports));
	assert(current.includes(selection));
	assert.equal(Object.keys(validateActorEmojiCacheEvidence(undefined, read, () => null)).length, 12);
	for (const changed of [
		current.replace(imports, '').replace(selection, ''),
		current.replace(imports, ''),
		current.replace(selection, ''),
		current.replace('isPublic: true, isExplorable: true', 'isPublic: false, isExplorable: true'),
		current.replace('const reader = createNoteReader', 'const reader = changedNoteReader'),
	]) {
		assert.notEqual(changed, current);
		assert.throws(() => validateActorEmojiCacheEvidence(undefined, file => file === path ? Buffer.from(changed) : read(file), () => null), /measured current input drift/);
	}
});

test('selection stream component patches preserve exact stats inputs and reject other current bytes', () => {
	const record = JSON.parse(read('docs/superpowers/compatibility/stream/selection/compatibility-predecessor.json'));
	const hash = bytes => createHash('sha256').update(bytes).digest('hex');
	for (const [path, binding] of Object.entries(record.files)) {
		const current = read(path);
		assert.equal(hash(projectParallelInput(path, current, binding.currentSha256)), binding.currentSha256, path);
		const previous = projectParallelInput(path, current, binding.previousSha256);
		assert.equal(hash(previous), binding.previousSha256, path);
		assert.notEqual(hash(previous), binding.currentSha256, 'historical bytes are not current input');
		const changed = Buffer.concat([current, Buffer.from('\n')]);
		assert.equal(projectParallelInput(path, changed, binding.previousSha256), changed, path);
	}
});
