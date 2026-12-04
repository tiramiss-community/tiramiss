/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import type { Queue } from 'bullmq';

// Keep the pinned upstream names even before their handlers are ported; handoff owns readiness.
const currentSchedulerKeys = new Set([
	'tickCharts', 'resyncCharts', 'cleanCharts', 'aggregateRetention', 'clean',
	'checkExpiredMutings', 'bakeBufferedReactions', 'checkModeratorsActivity', 'cleanRemoteNotes',
]);

export async function cleanObsoleteSystemSchedulers(queue: Pick<Queue, 'getJobSchedulers' | 'removeJobScheduler'>): Promise<void> {
	const schedulers = await queue.getJobSchedulers();
	for (const scheduler of schedulers) {
		if (!currentSchedulerKeys.has(scheduler.key)) {
			await queue.removeJobScheduler(scheduler.key);
		}
	}
}
