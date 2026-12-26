/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { AccessDenied, compileInput, requireCredential } from '../access/public.js';
import { isVisibleForViewer } from './visibility.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { NoteFacts } from './model.js';

export type PollVoteNote = Pick<NoteFacts, 'id' | 'userId' | 'userHost' | 'visibility' | 'visibleUserIds' | 'replyUserId' | 'mentions'> & {
	hasPoll: boolean;
	localOnly: boolean;
	uri: string | null;
};

export interface PollVoteRow {
	id: string;
	noteId: string;
	userId: string;
	choice: number;
}

export interface PollVoteOwner {
	uri: string | null;
	inbox: string | null;
}

export interface PollVotePorts {
	readActor(userId: string): Promise<AccessFacts & { movedToUri: string | null; host: string | null }>;
	readNote(noteId: string): Promise<PollVoteNote | null>;
	isFollowing(userId: string, authorId: string): Promise<boolean>;
	isBlocked(userId: string, authorId: string): Promise<boolean>;
	readPoll(noteId: string): Promise<{ choices: string[]; multiple: boolean; expiresAt: Date | null }>;
	readChoices(noteId: string, userId: string): Promise<number[]>;
	insertVote(vote: PollVoteRow): Promise<PollVoteRow>;
	incrementVotes(noteId: string, choice: number): Promise<void>;
	readOwner(userId: string): Promise<PollVoteOwner>;
	newId(now: number): string;
	publishVote(note: PollVoteNote, vote: Pick<PollVoteRow, 'choice' | 'userId'>): void;
	deliverRemoteVote(note: PollVoteNote, vote: Pick<PollVoteRow, 'id' | 'userId'>, name: string | undefined, owner: PollVoteOwner): void;
	deliverQuestionUpdate(noteId: string): void;
}

const definitions = {
	NO_SUCH_NOTE: { message: 'No such note.', id: 'ecafbd2e-c283-4d6d-aecb-1a0a33b75396' },
	NO_POLL: { message: 'The note does not attach a poll.', id: '5f979967-52d9-4314-a911-1c673727f92f' },
	INVALID_CHOICE: { message: 'Choice ID is invalid.', id: 'e0cc9a04-f2e8-41e4-a5f1-4127293260cc' },
	ALREADY_VOTED: { message: 'You have already voted.', id: '0963fc77-efac-419b-9424-b391608dc6d8' },
	ALREADY_EXPIRED: { message: 'The poll is already expired.', id: '1022a357-b085-4054-9083-8f8de358337e' },
	YOU_HAVE_BEEN_BLOCKED: { message: 'You cannot vote this poll because you have been blocked by this user.', id: '85a5377e-b1e9-4617-b0b9-5bea73331e49' },
	YOUR_ACCOUNT_MOVED: { message: 'You have moved your account.', id: '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31', kind: 'permission' },
} as const;

export class PollVoteError extends Error {
	readonly definition;

	constructor(readonly code: keyof typeof definitions) {
		super(definitions[code].message);
		this.definition = definitions[code];
	}
}

const parse = compileInput<{ noteId: string; choice: number }>({
	type: 'object',
	properties: { noteId: { type: 'string', format: 'misskey:id' }, choice: { type: 'integer' } },
	required: ['noteId', 'choice'],
});

export function createPollVote(ports: PollVotePorts) {
	return async (access: AccessRequest, input: unknown, currentTime: () => number): Promise<void> => {
		const { userId } = requireCredential(access.credential);
		const actor = await ports.readActor(userId);
		if (actor.isSuspended) {
			throw new AccessDenied('YOUR_ACCOUNT_SUSPENDED');
		}
		if (actor.movedToUri) {
			throw new PollVoteError('YOUR_ACCOUNT_MOVED');
		}
		access.authorizeFacts(actor);

		const { noteId, choice } = parse(input);
		const now = currentTime();
		const note = await ports.readNote(noteId);
		const viewer = { id: userId, host: actor.host };
		if (note === null || (!isVisibleForViewer(note, viewer, false)
			&& !(note.visibility === 'followers' && await ports.isFollowing(userId, note.userId)))) {
			throw new PollVoteError('NO_SUCH_NOTE');
		}
		if (!note.hasPoll) {
			throw new PollVoteError('NO_POLL');
		}
		if (note.userId !== userId && await ports.isBlocked(userId, note.userId)) {
			throw new PollVoteError('YOU_HAVE_BEEN_BLOCKED');
		}

		const poll = await ports.readPoll(noteId);
		if (poll.expiresAt !== null && poll.expiresAt.getTime() < now) {
			throw new PollVoteError('ALREADY_EXPIRED');
		}
		if (poll.choices[choice] == null) {
			throw new PollVoteError('INVALID_CHOICE');
		}
		const choices = await ports.readChoices(noteId, userId);
		if (poll.multiple ? choices.includes(choice) : choices.length !== 0) {
			throw new PollVoteError('ALREADY_VOTED');
		}

		// Upstream commits the vote first. A failed re-read or tally leaves the vote row and starts no effects.
		const vote = await ports.insertVote({ id: ports.newId(now), noteId, userId, choice });
		await ports.incrementVotes(noteId, choice);
		ports.publishVote(note, { choice, userId });

		if (note.userHost !== null) {
			const owner = await ports.readOwner(note.userId);
			ports.deliverRemoteVote(note, { id: vote.id, userId }, poll.choices[vote.choice], owner);
		}
		ports.deliverQuestionUpdate(note.id);
	};
}
