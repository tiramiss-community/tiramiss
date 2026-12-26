/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { AccessDenied, compileInput, requireCredential } from '../access/public.js';
import { ChannelError, renderChannel } from './public.js';
import { planPagination } from '../shared/pagination.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { ChannelPorts } from './public.js';
import type { PaginationInput, PaginationPlan } from '../shared/pagination.js';

export type ChannelFollowOperation = 'follow' | 'unfollow' | 'followed';

export interface ChannelFollowingPorts extends Pick<ChannelPorts, 'find' | 'load' | 'newId' | 'createdAtFromId'> {
	readActor(id: string, now: number): Promise<AccessFacts & { movedToUri: string | null }>;
	insert(id: string, followerId: string, followeeId: string): Promise<boolean>;
	delete(followerId: string, followeeId: string): Promise<void>;
	list(userId: string, pagination: PaginationPlan, limit: number): Promise<string[]>;
	publish(type: 'followChannel' | 'unfollowChannel', body: { userId: string; channelId: string }): void;
	idFromDate(date: number): string;
}

const id = { type: 'string', format: 'misskey:id' };

const validateId = compileInput<{ channelId: string }>({
	type: 'object',
	properties: { channelId: id },
	required: ['channelId'],
});

const validateList = compileInput<PaginationInput & { limit: number }>({
	type: 'object',
	properties: {
		sinceId: id,
		untilId: id,
		sinceDate: { type: 'integer' },
		untilDate: { type: 'integer' },
		limit: { type: 'integer', minimum: 1, maximum: 100, default: 5 },
	},
	required: [],
});

export function createChannelFollowing(ports: ChannelFollowingPorts) {
	return {
		async execute(operation: ChannelFollowOperation, access: AccessRequest, raw: unknown, now: number) {
			const { userId } = requireCredential(access.credential);
			const facts = await ports.readActor(userId, now);
			if (facts.isSuspended) {
				throw new AccessDenied('YOUR_ACCOUNT_SUSPENDED');
			}
			if (operation !== 'followed' && facts.movedToUri) {
				throw new ChannelError(
					'YOUR_ACCOUNT_MOVED',
					'56f20ec9-fd06-4fa5-841b-edd6d7d4fa31',
					'You have moved your account.',
				);
			}
			access.authorizeFacts(facts);

			if (operation === 'followed') {
				const input = validateList(raw);
				const ids = await ports.list(userId, planPagination(input, ports.idFromDate), input.limit);
				return Promise.all(
					ids.map(async (channelId) => {
						const row = await ports.find(channelId);
						if (!row) {
							throw new Error('FOLLOWED_CHANNEL_DISAPPEARED');
						}
						return renderChannel(row, await ports.load(row, userId, false, now), ports.createdAtFromId);
					}),
				);
			}

			const { channelId } = validateId(raw);
			if (!(await ports.find(channelId))) {
				throw new ChannelError(
					'NO_SUCH_CHANNEL',
					operation === 'follow' ? 'c0031718-d573-4e85-928e-10039f1fbb68' : '19959ee9-0153-4c51-bbd9-a98c49dc59d6',
					'No such channel.',
				);
			}
			if (operation === 'follow') {
				if (!(await ports.insert(ports.newId(), userId, channelId))) {
					throw new ChannelError(
						'ALREADY_FOLLOWING',
						'7db31665-651e-40c1-8e6e-28e9ad829a2d',
						'You are already following that channel.',
					);
				}
			} else {
				await ports.delete(userId, channelId);
			}
			ports.publish(operation === 'follow' ? 'followChannel' : 'unfollowChannel', { userId, channelId });
		},
	};
}
