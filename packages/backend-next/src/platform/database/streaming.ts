/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiAntenna, MiRole, MiUserList, MiUserListMembership, MiClip, MiBlocking, MiChannelFollowing, MiChannelMuting, MiFollowing, MiMuting, MiNote, MiNoteReaction, MiRenoteMuting, MiUser, MiUserProfile } from 'backend-upstream/entities';
import { EntityNotFoundError, type EntityManager } from 'typeorm';
import { readFromPrimary } from './primary-read.js';
import { settleAll } from '../../application/settle-all.js';
import { emptyStreamFacts } from '../../modules/stream/public.js';
import { readNotePlan, renderNote } from '../../modules/note/public.js';
import { normalizeReaction } from '../../modules/note/public.js';
import { allowsPermission } from '../../modules/access/public.js';
import { readStreamingTimelinePolicies } from './streaming-timeline-policies.js';
import { createTokenAuthenticator } from './authenticate.js';
import { createNoteReader } from './note-reader.js';
import { readMeta } from './meta.js';
import type { Redis } from 'ioredis';
import type { Logger } from '../../application/logger.js';
import type { ActorEmojiCache } from '../actor-emoji-cache.js';
import type { NoteMediaOptions } from './note-files.js';
import type { StreamFacts, StreamNote } from '../../modules/stream/public.js';

export function createStreamingReader(manager: EntityManager, redis: Redis, logger: Logger, options: NoteMediaOptions, actorEmojis?: Pick<ActorEmojiCache, 'remote'>, channelMuting?: { fetch(userId: string): Promise<Set<string>> }, userMuting?: { muted: { fetch(id: string): Promise<Set<string>> }; renoteMuted: { fetch(id: string): Promise<Set<string>> } }) {
	const authenticate = createTokenAuthenticator(manager, logger);
	const reader = createNoteReader(manager, redis, options, actorEmojis);
	return {
		async authenticate(token: string | null) {
			const caller = await authenticate(token);
			return caller === null ? null : {
				userId: caller.credential.userId,
				canReadAccount: allowsPermission(caller.credential, 'read:account'),
				isSuspended: caller.isSuspended,
				tokenPermissions: caller.credential.native ? undefined : [...caller.credential.permissions],
			};
		},
		clip: (id: string) => readFromPrimary(manager.dataSource, primary => primary.getRepository(MiClip).findOne({ where: { id }, select: { userId: true, isPublic: true } })),
		selection: {
			ownsList: (id: string, userId: string) => manager.getRepository(MiUserList).existsBy({ id, userId }),
			async listMemberships(id: string) {
				// Match upstream's projection: withReplies is absent even when enabled in storage.
				const members = await manager.getRepository(MiUserListMembership).find({ where: { userListId: id }, select: { userId: true } });
				return new Map(members.map(member => [member.userId, { withReplies: member.withReplies }]));
			},
			roleAvailable: (id: string) => manager.getRepository(MiRole).existsBy({ id, isPublic: true, isExplorable: true }),
			ownsAntenna: (id: string, userId: string) => manager.getRepository(MiAntenna).existsBy({ id, userId }),
		},
		timelinePolicies: (userId: string | null) => readStreamingTimelinePolicies(manager, userId, options.createdAtFromId, Date.now()),
		async readFacts(userId: string | null): Promise<StreamFacts> {
			const facts = emptyStreamFacts(userId);
			facts.ugcVisibilityForVisitor = (await readMeta(manager)).ugcVisibilityForVisitor;
			if (userId === null) {
				return facts;
			}
			const [profile, following, channels, mutedChannels, muted, blocked, renoteMuted] = await settleAll([
				manager.getRepository(MiUserProfile).findOneByOrFail({ userId }),
				manager.getRepository(MiFollowing).findBy({ followerId: userId }),
				manager.getRepository(MiChannelFollowing).findBy({ followerId: userId }),
				channelMuting ? channelMuting.fetch(userId) : manager.getRepository(MiChannelMuting).findBy({ userId }).then(rows => new Set(rows.map(row => row.channelId))),
				userMuting ? userMuting.muted.fetch(userId) : manager.getRepository(MiMuting).findBy({ muterId: userId }).then(rows => new Set(rows.map(row => row.muteeId))),
				manager.getRepository(MiBlocking).findBy({ blockeeId: userId }),
				userMuting ? userMuting.renoteMuted.fetch(userId) : manager.getRepository(MiRenoteMuting).findBy({ muterId: userId }).then(rows => new Set(rows.map(row => row.muteeId))),
			]);
			return { ...facts, following: new Map(following.map(f => [f.followeeId, { withReplies: f.withReplies }])),
												followingChannels: new Set(channels.map(c => c.followeeId)), mutedChannels,
												mutedUsers: muted, blockingUsers: new Set(blocked.map(b => b.blockerId)),
												renoteMutedUsers: renoteMuted, mutedInstances: new Set(profile.mutedInstances) };
		},
		async hidingFollowing(userId: string | null): Promise<ReadonlySet<string>> {
			return new Set(userId ? (await manager.getRepository(MiFollowing).findBy({ followerId: userId })).map(f => f.followeeId) : []);
		},
		async repack(id: string, userId: string | null) {
			const notes = await readNotePlan([id], reader.readNotes);
			if (!notes.has(id)) {
				throw new EntityNotFoundError(MiNote, { id });
			}
			const now = Date.now();
			return renderNote(id, await reader.readMaterials(notes, userId, now), userId, now);
		},
		async reaction(note: StreamNote, userId: string | null): Promise<string | undefined> {
			if (!userId) {
				return undefined;
			}
			const count = Object.values(note.reactions ?? {}).reduce((sum, n) => sum + n, 0);
			if (!count) {
				return undefined;
			}
			const pairs = note.reactionAndUserPairCache;
			if (Array.isArray(pairs) && count <= pairs.length) {
				const pair = pairs.find((value: unknown) => typeof value === 'string' && value.startsWith(userId)) as string | undefined;
				return pair ? normalizeReaction(pair.split('/')[1]) : undefined;
			}
			if (options.createdAtFromId(note.id) + 2000 > Date.now()) {
				return undefined;
			}
			const reaction = await manager.getRepository(MiNoteReaction).findOneBy({ noteId: note.id, userId });
			return reaction ? normalizeReaction(reaction.reaction) : undefined;
		},
		async touchActivity(userId: string) {
			const user = await manager.getRepository(MiUser).findOneByOrFail({ id: userId });
			await manager.getRepository(MiUser).update(userId, { lastActiveDate: new Date() });
			if (user.isHibernated) {
				await settleAll([
					manager.getRepository(MiUser).update(userId, { isHibernated: false }),
					manager.getRepository(MiFollowing).update({ followerId: userId }, { isFollowerHibernated: false }),
				]);
			}
		},
	};
}
