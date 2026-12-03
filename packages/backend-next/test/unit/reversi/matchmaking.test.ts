/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createReversiMatchmaking } from '../../../src/modules/reversi/matchmaking.js';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import type { MatchmakingPorts } from '../../../src/modules/reversi/matchmaking.js';
const access = () => createAccessRequest({ requireCredential: true }, { userId: 'me', native: true });

function setup() {
	const ports: MatchmakingPorts = {
		actor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false }), userExists: async () => true,
		recent: vi.fn(async () => null), invitations: vi.fn(async () => []), waiting: vi.fn(async () => []),
		invite: vi.fn(async () => { }), enqueue: vi.fn(async () => { }), removeInvitation: vi.fn(async () => { }), removeWaiting: vi.fn(async () => { }),
		users: async ids => ids.map(id => ({ id })), create: vi.fn(async (a, b, rules) => ({ id: 'game', user1Id: a, user2Id: b, noIrregularRules: rules })),
		game: async row => row, publish: vi.fn(),
	};
	return { ports, usecase: createReversiMatchmaking(ports) };
}

test('specific invite publishes the inviter and does not create a game', async () => {
	const { ports, usecase } = setup();
	expect(await usecase.match(access(), { userId: 'other' }, 100, 0)).toBeUndefined();
	expect(ports.invite).toHaveBeenCalledWith('other', 'me', 100);
	expect(ports.publish).toHaveBeenCalledWith('other', 'invited', { user: { id: 'me' } });
	expect(ports.create).not.toHaveBeenCalled();
});
test('random matching prioritizes incoming invitations and ignores irregular option there', async () => {
	const { ports, usecase } = setup();
	vi.mocked(ports.invitations).mockResolvedValue(['first', 'second']);
	expect(await usecase.match(access(), { noIrregularRules: true }, 100, 0.9)).toMatchObject({ user1Id: 'second', user2Id: 'me', noIrregularRules: false });
	expect(ports.removeInvitation).toHaveBeenCalledWith('me', 'second');
	expect(ports.waiting).not.toHaveBeenCalled();
	expect(ports.publish).toHaveBeenCalledWith('second', 'matched', { game: expect.any(Object) });
});
test('random matching skips own prefixed entries, combines rules and removes both forms', async () => {
	const { ports, usecase } = setup();
	vi.mocked(ports.waiting).mockResolvedValue(['me:noIrregularRules', 'other:noIrregularRules']);
	expect(await usecase.match(access(), {}, 100, 0)).toMatchObject({ noIrregularRules: true });
	expect(ports.removeWaiting).toHaveBeenCalledWith(['me', 'other', 'me:noIrregularRules', 'other:noIrregularRules']);
});
test('recent game avoids side effects, multiple bypasses lookup and cancellation removes only own entries', async () => {
	const { ports, usecase } = setup();
	vi.mocked(ports.recent).mockResolvedValue({ id: 'old' });
	expect(await usecase.match(access(), {}, 100, 0)).toEqual({ id: 'old' });
	await usecase.match(access(), { multiple: true }, 100, 0);
	expect(ports.recent).toHaveBeenCalledTimes(1);
	expect(ports.enqueue).toHaveBeenCalledWith('me', false, 100);
	await usecase.cancel(access(), {}, 100);
	expect(ports.removeWaiting).toHaveBeenCalledWith(['me', 'me:noIrregularRules']);
	await usecase.cancel(access(), { userId: 'other' }, 100);
	expect(ports.removeInvitation).toHaveBeenCalledWith('other', 'me');
});
test('self and missing target fail before Redis writes', async () => {
	const { ports, usecase } = setup();
	await expect(usecase.match(access(), { userId: 'me' }, 100, 0)).rejects.toMatchObject({ code: 'TARGET_IS_YOURSELF' });
	ports.userExists = async () => false;
	await expect(usecase.match(access(), { userId: 'missing' }, 100, 0)).rejects.toMatchObject({ code: 'NO_SUCH_USER' });
	expect(ports.invite).not.toHaveBeenCalled();
});
