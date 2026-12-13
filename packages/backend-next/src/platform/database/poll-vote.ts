/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiBlocking, MiFollowing, MiNote, MiPoll, MiPollVote, MiUser } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { PollVotePorts } from '../../modules/note/public.js';

export function createPollVoteStore(manager: EntityManager) {
	const users = manager.getRepository(MiUser);
	const notes = manager.getRepository(MiNote);
	const polls = manager.getRepository(MiPoll);
	const votes = manager.getRepository(MiPollVote);
	return {
		async readActor(userId) {
			const user = await users.findOneOrFail({ where: { id: userId }, select: { isSuspended: true, movedToUri: true, host: true } });
			return { ...user, isModerator: false, isAdministrator: false };
		},
		readNote: noteId => notes.findOne({
			where: { id: noteId },
			select: { id: true, userId: true, userHost: true, visibility: true, visibleUserIds: true, replyUserId: true, mentions: true, hasPoll: true, localOnly: true, uri: true },
		}),
		isFollowing: (userId, authorId) => manager.getRepository(MiFollowing).existsBy({ followerId: userId, followeeId: authorId }),
		isBlocked: (userId, authorId) => manager.getRepository(MiBlocking).existsBy({ blockerId: authorId, blockeeId: userId }),
		readPoll: noteId => polls.findOneOrFail({ where: { noteId }, select: { choices: true, multiple: true, expiresAt: true } }),
		async readChoices(noteId, userId) {
			const rows = await votes.find({ where: { noteId, userId }, select: { choice: true } });
			return rows.map(row => row.choice);
		},
		async insertVote(vote) {
			const result = await votes.insert(vote);
			// insertOne's ordinary read can miss a committed row when the replica lags.
			return await votes.findOneOrFail({ where: result.identifiers[0] });
		},
		async incrementVotes(noteId, choice) {
			// Updating the array element in PostgreSQL preserves concurrent increments from different voters.
			await manager.query('UPDATE poll SET votes[$1] = votes[$1] + 1 WHERE "noteId" = $2', [choice + 1, noteId]);
		},
		readOwner: userId => users.findOneOrFail({ where: { id: userId }, select: { id: true, uri: true, inbox: true } }),
	} satisfies Omit<PollVotePorts, 'newId' | 'publishVote' | 'deliverRemoteVote' | 'deliverQuestionUpdate'>;
}
