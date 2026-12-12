/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiUser } from 'backend-upstream/entities';
import { createChatRooms, ChatRoomNotFound, ChatCreatorMoved } from '../modules/chat/rooms.js';
import { evaluatePolicies, evaluatePrivileges, selectApplicableRoles } from '../modules/role/public.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createChatRoomStore } from '../platform/database/chat-rooms.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { appendModerationLog } from '../platform/database/moderation-log.js';
import { createApiRateLimiter } from '../platform/api-rate-limit.js';
import { createIdCodec } from '../platform/id-codec.js';
import { ipRateActor } from './flash-http.js';
import type { ApiErrorBody } from '../http/api-error.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

const roomErrors = {
	update: 'fcdb0f92-bda6-47f9-bd05-343e0e020932',
	delete: 'd4e3753d-97bf-4a19-ab8e-21080fbc0f4b',
	show: '857ae02f-8759-4d20-9adb-6e95fffe4fd7',
};

class ChatCreateRateExceeded extends Error {
	constructor(readonly info: object) {
		super('Rate limit exceeded. Please try again later.');
	}
}

export function createChatRoomsHttp(resources: Pick<RuntimeResources, 'dataSource' | 'redis' | 'logger'>, config: RuntimeConfig) {
	const { manager } = resources.dataSource;
	const ids = createIdCodec(config.id);
	const consume = createApiRateLimiter(resources.redis);
	const pending = new Set<Promise<void>>();

	async function limitCreate(actorId: string, factor: number) {
		const exceeded = await consume({ key: 'chat/rooms/create', duration: 86400000, max: 10 }, actorId, factor);
		if (exceeded !== null) {
			throw new ChatCreateRateExceeded(exceeded);
		}
	}

	const application = createChatRooms({
		...createChatRoomStore(manager, { url: config.url, createdAtFromId: ids.createdAtFromId }),
		...ids,
		now: Date.now,
		limitCreate,
		async readMoved(userId) {
			const user = await manager.getRepository(MiUser).findOneByOrFail({ id: userId });
			return Boolean(user.movedToUri);
		},
		async readActor(userId, now) {
			const facts = await readRoleAuthorizationFacts(manager, userId, ids.createdAtFromId);
			const roles = selectApplicableRoles(facts.roles, facts.assignments, facts.user, now);
			const policies = evaluatePolicies({ userId, roles, basePolicies: facts.instance.basePolicies, uploadLimitBytes: Infinity });
			return {
				...evaluatePrivileges(userId, facts.instance.rootUserId, roles),
				isSuspended: facts.user.isSuspended,
				chatAvailability: policies.chatAvailability,
				rateLimitFactor: policies.rateLimitFactor,
			};
		},
		async clearUnread(roomId, userIds) {
			const pipeline = resources.redis.pipeline();
			for (const userId of userIds) {
				pipeline.del(`newRoomChatMessageExists:${userId}:${roomId}`);
				pipeline.srem(`newChatMessagesExists:${userId}`, `room:${roomId}`);
			}
			const results = await pipeline.exec();
			if (results === null) {
				throw new Error('Unread cleanup pipeline returned no results');
			}
			for (const [error] of results) {
				if (error !== null) {
					throw error;
				}
			}
		},
		audit(entry) {
			const task = appendModerationLog(manager, entry, ids.newId).catch(error => {
				try {
					resources.logger.error('chat.room-delete-audit-failed', { error });
				} catch { /* A diagnostics failure cannot change the deletion result. */ }
			});
			pending.add(task);
			void task.then(() => pending.delete(task));
		},
	});

	const app = createApiEndpoints({
		authenticate: createTokenAuthenticator(manager, resources.logger),
		logger: resources.logger,
		endpoints: (['create', 'update', 'delete', 'show', 'owned'] as const).map(operation => ({
			name: `chat/rooms/${operation}`,
			access: { requireCredential: true, kind: operation === 'show' || operation === 'owned' ? 'read:chat' : 'write:chat' },
			limitGuest: operation === 'create' ? async ip => {
				if (ip !== undefined && config.enableIpRateLimit !== false) {
					await limitCreate(ipRateActor(ip), 1);
				}
			} : undefined,
			handle: (access, input) => application[operation](access, input, Date.now()),
			errors(error): ApiErrorBody | undefined {
				if (error instanceof ChatRoomNotFound && operation in roomErrors) {
					return { message: 'No such room.', code: 'NO_SUCH_ROOM', id: roomErrors[operation as keyof typeof roomErrors] };
				}
				if (error instanceof ChatCreatorMoved) {
					return { message: 'You have moved your account.', code: 'YOUR_ACCOUNT_MOVED', kind: 'permission', id: '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31' };
				}
				if (error instanceof ChatCreateRateExceeded) {
					return { message: error.message, code: 'RATE_LIMIT_EXCEEDED', kind: 'client', id: 'd5826d14-3982-4d2e-8011-b9e9f02499ef', status: 429, info: error.info };
				}
				return undefined;
			},
		})),
	});
	return { app, async idle() {
		while (pending.size > 0) {
			await Promise.all([...pending]);
		}
	} };
}
