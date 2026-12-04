/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
export const chartCleanupSeries = [
	{ name: 'federation', metrics: ['deliveredInstances', 'inboxInstances', 'stalled'] },
	{ name: 'notes', metrics: [] },
	{ name: 'users', metrics: [] },
	{ name: 'activeUsers', metrics: ['read', 'write', 'registeredWithinWeek', 'registeredWithinMonth', 'registeredWithinYear', 'registeredOutsideWeek', 'registeredOutsideMonth', 'registeredOutsideYear'] },
	{ name: 'instance', metrics: [] },
	{ name: 'perUserNotes', metrics: [] },
	{ name: 'perUserPv', metrics: ['upv.user', 'upv.visitor'] },
	{ name: 'drive', metrics: [] },
	{ name: 'perUserReactions', metrics: [] },
	{ name: 'perUserFollowing', metrics: [] },
	{ name: 'perUserDrive', metrics: [] },
	{ name: 'apRequest', metrics: [] },
] as const;

export interface ChartCleanupInput {
	series: typeof chartCleanupSeries[number]['name'];
	span: 'hour' | 'day';
	metrics: readonly string[];
	after: number;
	before: number;
}

export function createChartCleanup(store: { clear(input: ChartCleanupInput): Promise<void> }, clock: () => number) {
	const pending = new Set<Promise<void>>();
	const clear = (input: ChartCleanupInput) => {
		const task = Promise.resolve().then(() => store.clear(input));
		pending.add(task);
		void task.then(() => pending.delete(task), () => pending.delete(task));
		return task;
	};
	return {
		async clean(): Promise<void> {
			for (const { name: series, metrics } of chartCleanupSeries) {
				const current = Math.floor(clock() / 1000);
				if (metrics.length === 0) {
					continue;
				}
				await Promise.all((['hour', 'day'] as const).map(span => clear({ series, span, metrics, after: current - 259200, before: current - 86400 })));
			}
		},
		async idle(): Promise<void> {
			// A rejected span does not cancel its sibling; shutdown must retain the DB until both settle.
			while (pending.size > 0) {
				await Promise.allSettled([...pending]);
			}
		},
	};
}
