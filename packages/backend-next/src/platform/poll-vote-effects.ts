/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { renderVote } from '../modules/federation/public.js';
import type { DeliverOne } from '../modules/federation/public.js';
import type { PollVotePorts } from '../modules/note/public.js';
import type { Logger } from '../application/logger.js';

type VoteEffects = Pick<PollVotePorts, 'publishVote' | 'deliverRemoteVote' | 'deliverQuestionUpdate'>;

export function createPollVoteEffects(ports: {
	publish(note: Parameters<VoteEffects['publishVote']>[0], body: { choice: number; userId: string }): Promise<void>;
	enqueue(input: DeliverOne): Promise<void>;
	deliverQuestionUpdate(noteId: string): Promise<void>;
	selfUrl: string;
	currentTime(): number;
	logger: Logger;
}): VoteEffects & { idle(): Promise<void> } {
	const pending = new Set<Promise<void>>();

	function track(task: Promise<void>, noteId: string, kind: string): void {
		const handled = task.catch(error => ports.logger.error('poll-vote.effect-failed', { noteId, kind, error }));
		pending.add(handled);
		void handled.then(() => pending.delete(handled));
	}

	return {
		publishVote(note, { choice, userId }) {
			track(ports.publish(note, { choice, userId }), note.id, 'stream');
		},
		deliverRemoteVote(note, vote, name, owner) {
			const activity = renderVote({ userId: vote.userId, voteId: vote.id, ownerUri: owner.uri, noteUri: note.uri, name }, ports.selfUrl, ports.currentTime());
			track(ports.enqueue({ user: { id: vote.userId }, activity, to: owner.inbox, isSharedInbox: false }), note.id, 'remote-vote');
		},
		deliverQuestionUpdate(noteId) {
			track(ports.deliverQuestionUpdate(noteId), noteId, 'question-update');
		},
		async idle() {
			while (pending.size > 0) {
				await Promise.all([...pending]);
			}
		},
	};
}
