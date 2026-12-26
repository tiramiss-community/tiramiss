/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { AccessDenied, compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
export interface ChannelMutePorts {
	readActor(id: string): Promise<AccessFacts & {
		movedToUri: string | null;
	}>;
	channelExists(id: string): Promise<boolean>;
	isMuted(userId: string, channelId: string): Promise<boolean>;
	insert(row: {
		id: string;
		userId: string;
		channelId: string;
		expiresAt: Date | null;
	}): Promise<void>;
	delete(userId: string, channelId: string): Promise<void>;
	publish(type: 'muteChannel' | 'unmuteChannel', body: {
		userId: string;
		channelId: string;
	}): void;
	newId(): string;
}
export class ChannelMuteError extends Error {
	constructor(readonly code: string, readonly id: string, message: string) {
		super(message);
	}
}
const createInput = compileInput<{
	channelId: string;
	expiresAt?: number | null;
}>({ type: 'object', properties: {
		channelId: { type: 'string', format: 'misskey:id' }, expiresAt: { type: 'integer', nullable: true },
	}, required: ['channelId'] });
const deleteInput = compileInput<{
	channelId: string;
}>({ type: 'object', properties: { channelId: { type: 'string', format: 'misskey:id' } }, required: ['channelId'] });
export function createChannelMuting(ports: ChannelMutePorts) {
	return {
		async execute(operation: 'create' | 'delete', access: AccessRequest, raw: unknown, now: () => number): Promise<void> {
			const actor = requireCredential(access.credential);
			const facts = await ports.readActor(actor.userId);
			if (facts.isSuspended) {
				throw new AccessDenied('YOUR_ACCOUNT_SUSPENDED');
			}
			if (facts.movedToUri) {
				throw new ChannelMuteError('YOUR_ACCOUNT_MOVED', '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31', 'You have moved your account.');
			}
			access.authorizeFacts(facts);
			const params = operation === 'create' ? createInput(raw) : deleteInput(raw);
			if (!await ports.channelExists(params.channelId)) {
				throw new ChannelMuteError('NO_SUCH_CHANNEL', operation === 'create' ? '7174361e-d58f-31d6-2e7c-6fb830786a3f' : 'e7998769-6e94-d9c2-6b8f-94a527314aba', 'No such Channel.');
			}
			const muted = await ports.isMuted(actor.userId, params.channelId);
			if (operation === 'create') {
				if (muted) {
					throw new ChannelMuteError('ALREADY_MUTING_CHANNEL', '5a251978-769a-da44-3e89-3931e43bb592', 'You are already muting that user.');
				}
				const { expiresAt } = params as {
					expiresAt?: number | null;
				};
				if (expiresAt && expiresAt <= now()) {
					throw new ChannelMuteError('EXPIRES_AT_IS_PAST', '42b32236-df2c-a45f-fdbf-def67268f749', 'Cannot set past date to "expiresAt".');
				}
				await ports.insert({ id: ports.newId(), userId: actor.userId, channelId: params.channelId, expiresAt: expiresAt ? new Date(expiresAt) : null });
			} else {
				if (!muted) {
					throw new ChannelMuteError('NOT_MUTING_CHANNEL', '14d55962-6ea8-d990-1333-d6bef78dc2ab', 'You are not muting that channel.');
				}
				await ports.delete(actor.userId, params.channelId);
			}
			ports.publish(operation === 'create' ? 'muteChannel' : 'unmuteChannel', { userId: actor.userId, channelId: params.channelId });
		},
	};
}
