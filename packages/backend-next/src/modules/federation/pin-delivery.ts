/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { apContext } from './ap-context.js';
import { collectInboxes } from './deliver-recipients.js';
import type { FollowerInbox } from './deliver-recipients.js';
import type { DeliverBatch } from './deliver-job.js';

interface PinActivityInput {
	userId: string;
	noteId: string;
	type: 'Add' | 'Remove';
}

export function renderPinnedChange(input: PinActivityInput, selfUrl: string, activityId: string) {
	const actor = `${selfUrl}/users/${input.userId}`;
	return {
		'@context': apContext,
		type: input.type,
		actor,
		target: `${actor}/collections/featured`,
		object: `${selfUrl}/notes/${input.noteId}`,
		id: `${selfUrl}/${activityId}`,
	};
}

export function createDeliverPinnedChange(ports: {
	readActor(id: string): Promise<{ host: string | null }>;
	readFollowerInboxes(userId: string): Promise<FollowerInbox[]>;
	deliverToRelays(user: { id: string }, activity: Record<string, unknown>): Promise<void>;
	enqueue(batch: DeliverBatch): Promise<void>;
	selfUrl: string;
	newActivityId(): string;
}) {
	return async (input: PinActivityInput): Promise<void> => {
		if ((await ports.readActor(input.userId)).host !== null) {
			return;
		}
		const user = { id: input.userId };
		const activity = renderPinnedChange(input, ports.selfUrl, ports.newActivityId());
		const followers = async () => {
			const inboxes = await collectInboxes([{ type: 'Followers' }], () => ports.readFollowerInboxes(user.id));
			await ports.enqueue({ user, activity, inboxes });
		};
		const results = await Promise.allSettled([followers(), ports.deliverToRelays(user, activity)]);
		const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
		if (failures.length > 0) {
			throw new AggregateError(failures, 'pin change deliveries failed');
		}
	};
}
