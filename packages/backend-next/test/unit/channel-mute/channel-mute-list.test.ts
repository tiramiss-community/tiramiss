/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createMutedChannelList } from '../../../src/modules/channel-mute/list.js';
import { createAccessRequest, InputInvalid } from '../../../src/modules/access/public.js';

function fixture(overrides: { movedToUri?: string | null; isSuspended?: boolean } = {}) {
	return createMutedChannelList({
		readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false, movedToUri: null, ...overrides }),
		list: async () => [], load: async () => new Map(), createdAtFromId: () => 0,
	});
}

test('mute list validates raw input as an object after authenticating and authorizing the viewer', async () => {
	const execute = fixture();
	for (const input of [null, [], 'invalid', 1]) {
		const access = createAccessRequest({ requireCredential: true, kind: 'read:channels' }, { userId: 'alice', native: true });
		await expect(execute(access, input, Date.now)).rejects.toBeInstanceOf(InputInvalid);
		expect(access.authorized).toBe(true);
	}
	const access = createAccessRequest({ requireCredential: true, kind: 'read:channels' }, { userId: 'alice', native: true });
	expect(await execute(access, { limit: 'ignored' }, Date.now)).toEqual([]);
});

test('moved and suspension checks precede scope and malformed-input rejection', async () => {
	for (const [facts, code] of [
		[{ isSuspended: true, movedToUri: 'https://remote.test/actor' }, 'YOUR_ACCOUNT_SUSPENDED'],
		[{ movedToUri: 'https://remote.test/actor' }, 'YOUR_ACCOUNT_MOVED'],
	] as const) {
		const access = createAccessRequest({ requireCredential: true, kind: 'read:channels' }, { userId: 'alice', native: false, permissions: new Set(['write:channels']) });
		await expect(fixture(facts)(access, null, Date.now)).rejects.toMatchObject(code === 'YOUR_ACCOUNT_SUSPENDED' ? { reason: code } : { code });
		expect(access.authorized).toBe(false);
	}
});
