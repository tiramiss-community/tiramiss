/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Any, In } from 'typeorm';
import { MiNote, MiUser, MiPoll, MiPollVote, MiNoteReaction, MiFollowing, MiDriveFile, MiChannel, MiEmoji } from 'backend-upstream/entities';
import { settleAll } from '../../application/settle-all.js';
import { toPuny } from '../../modules/federation/public.js';
import { readNoteAuthors } from './note-authors.js';
import { noteFileView } from './note-files.js';
import { readMeta } from './meta.js';
import type { ActorEmojiCache } from '../actor-emoji-cache.js';
import type { NoteMediaOptions } from './note-files.js';
import type { EntityManager } from 'typeorm';
import type { Redis } from 'ioredis';
import type { NoteFacts, NoteFactsReader, NoteViewMaterials } from '../../modules/note/public.js';

export function createNoteReader(manager: EntityManager, redis: Redis, options: NoteMediaOptions, actorEmojis?: Pick<ActorEmojiCache, 'remote'>, selectedUsers: readonly MiUser[] = [], refreshUserIds: readonly string[] = []): NoteFactsReader {
	return {
		async readNotes(ids) {
			if (ids.length === 0) {
				return [];
			}
			return (await manager.getRepository(MiNote).findBy({ id: In([...ids]) })).map(row => noteFactsFromRow(row, options.createdAtFromId));
		},
		async readGuestAccess(note) {
			const author = await manager.getRepository(MiUser).findOneByOrFail({ id: note.userId });
			const meta = await readMeta(manager);
			return { authorRequiresSignin: author.requireSigninToViewContents, ugcVisibilityForVisitor: meta.ugcVisibilityForVisitor };
		},
		async readMaterials(notes, viewerId, now, extra, reactionRead): Promise<NoteViewMaterials> {
			const rows = [...notes.values()];
			const reactionIds = reactionRead
				? [...new Set('bufferedIds' in reactionRead ? reactionRead.bufferedIds : reactionRead)].filter(id => notes.has(id))
				: [...notes.keys()];
			const userIds = [...new Set([...rows.map(n => n.userId), ...(extra ? [extra.userId] : [])])];
			const fileIds = [...new Set([...rows.flatMap(n => n.fileIds), ...(extra?.fileIds ?? [])])];
			const channelIds = [...new Set([...rows.flatMap(n => n.channelId ? [n.channelId] : []), ...(extra?.channelIds ?? [])])];
			const pollIds = rows.filter(n => n.hasPoll).map(n => n.id);
			const meta = await readMeta(manager);
			const buffered = new Map<string, { deltas: Record<string, number>; pairs: string[] }>();
			if (meta.enableReactionsBuffering && reactionIds.length > 0) {
				const pipeline = redis.pipeline();
				for (const id of reactionIds) {
					pipeline.hgetall(`reactionsBufferDeltas:${id}`).zrange(`reactionsBufferPairs:${id}`, 0, -1);
				}
				const result = await pipeline.exec();
				if (!result || result.some(([error]) => error !== null)) {
					throw new Error('NOTE_REACTIONS_UNAVAILABLE');
				}
				for (const [index, id] of reactionIds.entries()) {
					buffered.set(id, { deltas: Object.fromEntries(Object.entries(result[index * 2][1] as Record<string, string>).map(([k, v]) => [k, parseInt(v, 10)])), pairs: result[index * 2 + 1][1] as string[] });
				}
			}
			const viewerReactionIds = viewerId && reactionRead && 'selectViewerIds' in reactionRead
				? [...reactionRead.selectViewerIds(buffered)] : reactionIds;
			// A page of nested Notes can collect more IDs than PostgreSQL accepts as separate binds.
			const [files, channels, polls, votes, reactions, followings] = await settleAll([
				fileIds.length ? manager.getRepository(MiDriveFile).findBy({ id: Any(fileIds) }) : [],
				channelIds.length ? manager.getRepository(MiChannel).findBy({ id: In(channelIds) }) : [],
				pollIds.length ? manager.getRepository(MiPoll).findBy({ noteId: In(pollIds) }) : [],
				viewerId && pollIds.length ? manager.getRepository(MiPollVote).findBy({ noteId: In(pollIds), userId: viewerId }) : [],
				viewerId && viewerReactionIds.length ? manager.getRepository(MiNoteReaction).findBy({ noteId: In(viewerReactionIds), userId: viewerId }) : [],
				viewerId && userIds.length ? manager.getRepository(MiFollowing).findBy({ followeeId: In(userIds), followerId: viewerId }) : [],
			]);
			// 作者の絵文字材料も全authorを集めて一度に取得する。
			const selected = new Map(selectedUsers.map(user => [user.id, user]));
			const missingUsers = userIds.filter(id => !selected.has(id) || refreshUserIds.includes(id));
			const emojiUsers = [...new Map([...selectedUsers.filter(user => userIds.includes(user.id)), ...(missingUsers.length ? await manager.getRepository(MiUser).find({ where: { id: In(missingUsers) }, select: { id: true, host: true, emojis: true } }) : [])].map(user => [user.id, user])).values()];
			const emojiNames = new Set<string>();
			const hosts = [...new Set([...rows.flatMap(n => n.userHost ? [n.userHost] : []), ...emojiUsers.flatMap(u => u.host ? [u.host] : [])])];
			for (const name of [...rows.flatMap(n => [...n.emojis, ...Object.keys(n.reactions)]), ...[...buffered.values()].flatMap(b => Object.keys(b.deltas)), ...(actorEmojis ? [] : emojiUsers.flatMap(u => u.emojis))]) {
				const bareName = name.replace(/^:/, '').replace(/:$/, '');
				emojiNames.add(bareName.split('@')[0]);
				const match = name.match(/@([\w.-]+):?$/);
				if (match && match[1] !== '.') {
					const host = toPuny(match[1]);
					if (host) {
						hosts.push(host);
					}
				}
			}
			const emojiUrls = new Map((hosts.length && emojiNames.size ? await manager.getRepository(MiEmoji).findBy({ host: Any([...new Set(hosts)]), name: Any([...emojiNames]) }) : []).map(e => [`${e.name}@${e.host}`, e.publicUrl || e.originalUrl]));
			const authorEmojiUrls = actorEmojis ? await actorEmojis.remote(emojiUsers, new URL(options.url).host) : emojiUrls;
			return {
				notes, authors: await readNoteAuthors(manager, userIds, viewerId, meta, options, now, authorEmojiUrls, actorEmojis !== undefined, selectedUsers, refreshUserIds),
				files: new Map(files.map(file => [file.id, noteFileView(file, meta.proxyRemoteFiles, options)])),
				channels: new Map(channels.map(c => [c.id, { id: c.id, name: c.name, color: c.color, isSensitive: c.isSensitive, allowRenoteToExternal: c.allowRenoteToExternal, userId: c.userId }])),
				polls: new Map(polls.map(p => [p.noteId, { multiple: p.multiple, expiresAt: p.expiresAt?.toISOString() ?? null, choices: p.choices, votes: p.votes, myChoices: votes.filter(v => v.noteId === p.noteId).map(v => v.choice) }])),
				myReactions: new Map(reactions.map(r => [r.noteId, r.reaction])), buffered,
				followedAuthorIds: new Set(followings.map(f => f.followeeId)), emojiUrls, localHost: new URL(options.url).host,
				ugcVisibilityForVisitor: meta.ugcVisibilityForVisitor,
			};
		},
	};
}

export function noteFactsFromRow(row: MiNote, createdAtFromId: (id: string) => number): NoteFacts {
	return {
		id: row.id, createdAtMs: createdAtFromId(row.id), userId: row.userId, userHost: row.userHost,
		text: row.text, name: row.name, cw: row.cw, visibility: row.visibility, localOnly: row.localOnly,
		reactionAcceptance: row.reactionAcceptance, visibleUserIds: row.visibleUserIds, mentions: row.mentions,
		tags: row.tags, emojis: row.emojis, fileIds: row.fileIds, replyId: row.replyId, replyUserId: row.replyUserId,
		renoteId: row.renoteId, channelId: row.channelId, renoteCount: row.renoteCount, repliesCount: row.repliesCount,
		clippedCount: row.clippedCount, reactions: row.reactions, reactionPairs: row.reactionAndUserPairCache,
		hasPoll: row.hasPoll, uri: row.uri, url: row.url,
	};
}
