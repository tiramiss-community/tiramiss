/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { apContext } from './ap-context.js';
import { collectInboxes } from './deliver-recipients.js';
import { renderApNote } from './note-activity.js';
import type { DeliverBatch } from './deliver-job.js';
import type { FollowerInbox } from './deliver-recipients.js';
import type { NoteActivityMaterials } from './note-activity.js';

export function renderVote(input: {
	userId: string; voteId: string; ownerUri: string | null; noteUri: string | null; name: string | undefined;
}, selfUrl: string, now: number) {
	const actor = `${selfUrl}/users/${input.userId}`;
	const id = `${actor}#votes/${input.voteId}`;
	const to = [input.ownerUri];
	return {
		'@context': apContext,
		id: `${id}/activity`,
		actor,
		type: 'Create',
		to,
		published: new Date(now).toISOString(),
		object: { id, type: 'Note', attributedTo: actor, to, inReplyTo: input.noteUri, name: input.name },
	};
}

export function createDeliverQuestionUpdate(ports: {
	readNote(noteId: string): Promise<{ userId: string; localOnly: boolean; readMaterials(): Promise<NoteActivityMaterials> } | null>;
	readAuthor(userId: string): Promise<{ host: string | null } | null>;
	readFollowerInboxes(userId: string): Promise<FollowerInbox[]>;
	deliverToRelays(user: { id: string }, activity: Record<string, unknown>): Promise<void>;
	enqueue(batch: DeliverBatch): Promise<void>;
	selfUrl: string;
	currentTime(): number;
}) {
	return async (noteId: string): Promise<void> => {
		const note = await ports.readNote(noteId);
		if (note === null) {
			throw new Error('note not found');
		}
		if (note.localOnly) {
			return;
		}
		const author = await ports.readAuthor(note.userId);
		if (author === null) {
			throw new Error('note not found');
		}
		if (author.host !== null) {
			return;
		}
		const materials = await note.readMaterials();

		const object = renderApNote(materials, { selfUrl: ports.selfUrl, now: ports.currentTime() }, false);
		const user = { id: note.userId };
		const activity = {
			'@context': apContext,
			id: `${ports.selfUrl}/users/${user.id}#updates/${ports.currentTime()}`,
			actor: `${ports.selfUrl}/users/${user.id}`,
			type: 'Update',
			to: ['https://www.w3.org/ns/activitystreams#Public'],
			object,
			published: new Date(ports.currentTime()).toISOString(),
		};
		const followers = async () => {
			const inboxes = await collectInboxes([{ type: 'Followers' }], () => ports.readFollowerInboxes(user.id));
			await ports.enqueue({ user, activity, inboxes });
		};
		const results = await Promise.allSettled([followers(), ports.deliverToRelays(user, activity)]);
		const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
		if (failures.length > 0) {
			throw new AggregateError(failures, 'Question update deliveries failed');
		}
	};
}
