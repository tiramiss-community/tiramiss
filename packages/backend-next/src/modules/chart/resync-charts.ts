/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import type { NoteChartStore } from './note-charts.js';

type Counts = { local: number; remote: number };

export function createChartResync(store: NoteChartStore, clock: () => number, readNotes: () => Promise<Counts>, resyncUsers: () => Promise<void>) {
	return async (): Promise<void> => {
		// The pinned global Drive tickMajor returns {}: resync must not create or rewrite Drive rows.
		// Its processor then resyncs Notes and Users sequentially; per-user charts are excluded.
		const counts = await readNotes();
		await store.save({ series: 'notes', group: null, diff: {}, absolute: { 'local.total': counts.local, 'remote.total': counts.remote }, now: clock() });
		await resyncUsers();
	};
}
