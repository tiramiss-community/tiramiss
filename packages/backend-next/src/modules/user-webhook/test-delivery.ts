/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { compileInput, requireCredential } from '../access/public.js';
import { UserWebhookError, webhookEvents } from './public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { NoteWebhookEvent, UserWebhookEvent, UserWebhookTarget } from './public.js';

const testInput = compileInput<{
	webhookId: string;
	type: typeof webhookEvents[number];
	override?: { url?: string; secret?: string };
}>({
	type: 'object',
	properties: {
		webhookId: { type: 'string', format: 'misskey:id' },
		type: { type: 'string', enum: webhookEvents },
		override: { type: 'object', properties: { url: { type: 'string' }, secret: { type: 'string' } } },
	},
	required: ['webhookId', 'type'],
});

function dummyUserLite(index: number) {
	return {
		id: `dummy-user-${index}`,
		name: `DummyUser${index}`,
		username: `dummy${index}`,
		host: null,
		avatarUrl: '',
		avatarBlurhash: null,
		avatarDecorations: [],
		isBot: false,
		isCat: true,
		emojis: {},
		onlineStatus: 'active',
		badgeRoles: [],
	};
}

function dummyDetailedUser(type: 'follow' | 'unfollow', initializedAt: number, now: number) {
	const following = type === 'follow';
	const oneDay = 24 * 60 * 60 * 1000;
	return {
		...dummyUserLite(following ? 1 : 3),
		url: null,
		uri: null,
		movedTo: null,
		alsoKnownAs: [],
		createdAt: new Date(now).toISOString(),
		updatedAt: new Date(initializedAt - oneDay * (following ? 7 : 15)).toISOString(),
		lastFetchedAt: new Date(initializedAt - oneDay * (following ? 5 : 2)).toISOString(),
		bannerUrl: null,
		bannerBlurhash: null,
		isLocked: false,
		isSilenced: false,
		isSuspended: false,
		description: null,
		location: null,
		birthday: null,
		lang: null,
		fields: [],
		verifiedLinks: [],
		followersCount: following ? 10 : 60,
		followingCount: following ? 5 : 70,
		notesCount: following ? 30 : 15900,
		pinnedNoteIds: [],
		pinnedNotes: [],
		pinnedPageId: null,
		pinnedPage: null,
		publicReactions: true,
		followersVisibility: 'public',
		followingVisibility: 'public',
		chatScope: 'mutual',
		canChat: true,
		twoFactorEnabled: false,
		usePasswordLessLogin: false,
		securityKeys: false,
		roles: [],
		memo: null,
		isFollowing: false,
		isFollowed: false,
		hasPendingFollowRequestFromYou: false,
		hasPendingFollowRequestToYou: false,
		isBlocking: false,
		isBlocked: false,
		isMuted: false,
		isRenoteMuted: false,
		notify: 'none',
		withReplies: true,
	};
}

function dummyNote(type: NoteWebhookEvent, clock: () => number, detail = true): Record<string, unknown> {
	const createdAt = new Date(clock()).toISOString();
	const user = dummyUserLite(type === 'renote' ? 2 : 1);
	const isReply = type === 'reply';
	const isRenote = type === 'renote';
	const isMention = type === 'mention';
	const originalId = 'dummy-note-1';

	const text = isMention ? '@dummy2 This is a mention to you.' : 'This is a dummy note for testing purposes.';
	return {
		id: `dummy-${type}-1`,
		createdAt,
		deletedAt: null,
		text: isRenote ? null : text,
		cw: null,
		userId: user.id,
		user,
		replyId: isReply ? originalId : null,
		renoteId: isRenote ? originalId : null,
		isHidden: false,
		visibility: 'public',
		mentions: isMention ? ['dummy-user-2'] : [],
		visibleUserIds: [],
		fileIds: [],
		files: [],
		tags: [],
		poll: null,
		emojis: {},
		channelId: null,
		channel: null,
		localOnly: true,
		reactionAcceptance: 'likeOnly',
		reactionEmojis: {},
		reactions: {},
		reactionCount: 0,
		renoteCount: 10,
		repliesCount: 5,
		reactionAndUserPairCache: [],
		...(detail ? {
			clippedCount: 0,
			reply: isReply ? dummyNote('note', clock, false) : null,
			renote: isRenote ? dummyNote('note', clock) : null,
			myReaction: null,
		} : {}),
	};
}

export function createUserWebhookTest(ports: {
	readActor(userId: string): Promise<AccessFacts>;
	find(id: string, userId: string): Promise<UserWebhookTarget | null>;
	startDelivery(target: UserWebhookTarget, event: UserWebhookEvent): void;
	clock(): number;
}) {
	// Dummy users keep the service initialization time across requests.
	const initializedAt = ports.clock();
	return async (access: AccessRequest, raw: unknown): Promise<void> => {
		const { userId } = requireCredential(access.credential);
		access.authorizeFacts(await ports.readActor(userId));
		const { webhookId, type, override } = testInput(raw);
		const hook = await ports.find(webhookId, userId);
		if (hook === null) {
			throw new UserWebhookError('NO_SUCH_WEBHOOK', '0c52149c-e913-18f8-5dc7-74870bfe0cf9', 'No such webhook.');
		}
		if (type === 'reaction') {
			return;
		}

		const target = {
			id: hook.id,
			userId: hook.userId,
			url: override?.url ?? hook.url,
			secret: override?.secret ?? hook.secret,
		};
		switch (type) {
			case 'note':
			case 'reply':
			case 'renote':
			case 'mention':
				ports.startDelivery(target, { type, content: { note: dummyNote(type, ports.clock) } });
				break;
			case 'follow':
			case 'unfollow':
				ports.startDelivery(target, { type, content: { user: dummyDetailedUser(type, initializedAt, ports.clock()) } });
				break;
			case 'followed':
				ports.startDelivery(target, { type, content: { user: dummyUserLite(2) } });
				break;
		}
	};
}
