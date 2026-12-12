/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { Queue } from 'bullmq';

export const POST_SCHEDULED_NOTE = 'postScheduledNote';

export function createScheduledNoteProducer(queue: () => Pick<Queue, 'add' | 'getJobs'>, now: () => number) {
	return {
		async schedule(id: string, at: Date): Promise<void> {
			if (at.getTime() <= now()) {
				return;
			}
			const delay = at.getTime() - now();
			await queue().add(id, { noteDraftId: id }, {
				delay,
				removeOnComplete: { age: 3600 * 24 * 7, count: 30 },
				removeOnFail: { age: 3600 * 24 * 7, count: 100 },
			});
		},
		async clear(id: string): Promise<void> {
			for (const job of await queue().getJobs(['delayed', 'waiting', 'active'])) {
				if (job.data.noteDraftId === id) {
					await job.remove();
				}
			}
		},
	};
}
