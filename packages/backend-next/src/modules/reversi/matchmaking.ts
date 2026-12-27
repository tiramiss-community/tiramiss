/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';

export interface MatchmakingPorts {
	actor(id: string): Promise<AccessFacts>;
	userExists(id: string): Promise<boolean>;
	recent(me: string, target: string | null, since: number): Promise<unknown | null>;
	invitations(me: string, since: number): Promise<string[]>;
	waiting(): Promise<string[]>;
	invite(target: string, me: string, now: number): Promise<void>;
	enqueue(me: string, rules: boolean, now: number): Promise<void>;
	removeInvitation(target: string, me: string): Promise<void>;
	removeWaiting(members: string[]): Promise<void>;
	users(ids: string[], viewer: string, now: number): Promise<Record<string, unknown>[]>;
	create(parent: string, child: string, rules: boolean, now: number): Promise<unknown>;
	game(row: unknown, now: number): Promise<unknown>;
	publish(userId: string, type: 'invited' | 'matched', body: unknown): void;
}
export class ReversiTargetError extends Error {
	constructor(readonly code: 'NO_SUCH_USER' | 'TARGET_IS_YOURSELF') {
		super(code === 'NO_SUCH_USER' ? 'No such user.' : 'Target user is yourself.');
	}
	get id() {
		return this.code === 'NO_SUCH_USER' ? '0b4f0559-b484-4e31-9581-3f73cee89b28' : '96fd7bd6-d2bc-426c-a865-d055dcd2828e';
	}
}
const target = { type: 'string', format: 'misskey:id', nullable: true };
const matchInput = compileInput<{ userId?: string | null; multiple: boolean; noIrregularRules: boolean }>({
	type: 'object', properties: {
		userId: target, multiple: { type: 'boolean', default: false }, noIrregularRules: { type: 'boolean', default: false },
	}, required: []
});
const cancelInput = compileInput<{ userId?: string | null }>({ type: 'object', properties: { userId: target }, required: [] });

export function createReversiMatchmaking(ports: MatchmakingPorts) {
	async function actor(access: AccessRequest) {
		const me = requireCredential(access.credential).userId;
		access.authorizeFacts(await ports.actor(me));
		return me;
	}

	async function matched(parent: string, child: string, rules: boolean, now: number) {
		const row = await ports.create(parent, child, rules, now);
		const game = await ports.game(row, now);
		ports.publish(parent, 'matched', { game });
		return game;
	}

	return {
		async match(access: AccessRequest, value: unknown, now: number, random: number) {
			const me = await actor(access);
			const input = matchInput(value);
			if (input.userId === me) {
				throw new ReversiTargetError('TARGET_IS_YOURSELF');
			}
			if (input.userId && !await ports.userExists(input.userId)) {
				throw new ReversiTargetError('NO_SUCH_USER');
			}
			if (!input.multiple) {
				const recent = await ports.recent(me, input.userId || null, now - 180000);
				if (recent) {
					return ports.game(recent, now);
				}
			}
			const invitations = await ports.invitations(me, now - 20000);
			const inviter = input.userId ? (invitations.includes(input.userId) ? input.userId : undefined) : invitations[Math.floor(random * invitations.length)];
			if (inviter) {
				await ports.removeInvitation(me, inviter);
				return matched(inviter, me, false, now);
			}
			if (input.userId) {
				await ports.invite(input.userId, me, now);
				const [user] = await ports.users([me], input.userId, now);
				ports.publish(input.userId, 'invited', { user });
				return;
			}
			const waiting = (await ports.waiting()).filter(id => !id.startsWith(me));
			if (waiting.length) {
				const [other, option] = waiting[0].split(':');
				await ports.removeWaiting([me, other, `${me}:noIrregularRules`, `${other}:noIrregularRules`]);
				return matched(other, me, input.noIrregularRules || option === 'noIrregularRules', now);
			}
			await ports.enqueue(me, input.noIrregularRules, now);
		},
		async cancel(access: AccessRequest, value: unknown, _now: number) {
			const me = await actor(access);
			const input = cancelInput(value);
			if (input.userId) {
				await ports.removeInvitation(input.userId, me);
			} else {
				await ports.removeWaiting([me, `${me}:noIrregularRules`]);
			}
		},
		async invitations(access: AccessRequest, _value: unknown, now: number) {
			const me = await actor(access);
			return ports.users(await ports.invitations(me, now - 20000), me, now);
		},
	};
}
