/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
export interface CleanRemoteNotesSettings {
	enabled: boolean;
	maxDurationMs: number;
	expiryDays: number;
}
export interface CleanupWindow { cursorLeft: string; newestLimit: string; limit: number }
export interface CleanupCandidate { id: string; isRemovable: boolean; isBase: boolean }
export interface CleanRemoteNotesResult {
	deletedCount: number;
	oldest: number | null;
	newest: number | null;
	cursor: string | null;
	skipped: boolean;
	transientErrors: number;
}
export interface CleanRemoteNotesDependencies {
	readSettings(): Promise<CleanRemoteNotesSettings>;
	readCursor(): Promise<string | null>;
	writeCursor(cursor: string | null): Promise<void>;
	minimumRoot(newestLimit: string): Promise<string | null>;
	candidates(input: CleanupWindow): Promise<CleanupCandidate[]>;
	nextRoots(input: CleanupWindow): Promise<string[]>;
	deleteNotes(ids: string[]): Promise<void>;
	errorCode(error: unknown): string | undefined;
	now(): number;
	monotonicNow(): number;
	newId(time: number): string;
	createdAtFromId(id: string): number;
	sleep(ms: number): Promise<void>;
}
export interface CleanupProgress {
	log(message: string): void;
	updateProgress(progress: number): void;
}

/** Direct cache eviction, matching upstream; ordinary notes/delete effects do not apply. */
export function createCleanRemoteNotes(dependencies: CleanRemoteNotesDependencies) {
	return async (job?: CleanupProgress): Promise<CleanRemoteNotesResult> => {
		const storedCursor = await dependencies.readCursor();
		const getConfig = async () => {
			const settings = await dependencies.readSettings();
			return { ...settings, newestLimit: dependencies.newId(dependencies.now() - 86400000 * settings.expiryDays) };
		};
		const initial = await getConfig();
		const stats = { deletedCount: 0, oldest: null as number | null, newest: null as number | null };
		if (!initial.enabled) {
			return { ...stats, cursor: storedCursor, skipped: true, transientErrors: 0 };
		}
		const started = dependencies.now();
		const minId = await dependencies.minimumRoot(initial.newestLimit);
		if (!minId) {
			await dependencies.writeCursor(null);
			return { ...stats, cursor: null, skipped: false, transientErrors: 0 };
		}
		let cursorLeft = storedCursor !== null && storedCursor < initial.newestLimit ? storedCursor : '0';
		if (cursorLeft !== '0') {
			job?.log(`Resuming remote notes cleanup from ${cursorLeft}`);
		}
		let limit = 100;
		let transientErrors = 0;
		const restart = async () => {
			await dependencies.writeCursor(null);
			cursorLeft = '0';
		};
		for (;;) {
			const config = await getConfig();
			if (!config.enabled) {
				break;
			}
			if (dependencies.now() - started >= config.maxDurationMs) {
				job?.log(`Reached maximum duration; last cursor: ${cursorLeft}`);
				job?.updateProgress(100);
				break;
			}
			const min = dependencies.createdAtFromId(minId);
			job?.updateProgress((dependencies.createdAtFromId(cursorLeft > minId ? cursorLeft : minId) - min) / (dependencies.createdAtFromId(config.newestLimit) - min) * 100);
			const queryStarted = dependencies.monotonicNow();
			const window = { cursorLeft, newestLimit: config.newestLimit, limit };
			let notes: CleanupCandidate[];
			try {
				notes = await dependencies.candidates(window);
			} catch (error) {
				if (dependencies.errorCode(error) !== '57014') {
					throw error;
				}
				if (limit > 10) {
					limit = Math.max(10, Math.floor(limit * 0.25));
					continue;
				}
				job?.log('Remote note tree query timed out; advancing past the next ten roots.');
				// Advance with a cheap root query; the next CTE rechecks all references.
				const roots = await dependencies.nextRoots({ ...window, limit: 11 });
				const next = roots.at(10);
				if (!next) {
					await restart();
					break;
				}
				cursorLeft = next;
				await dependencies.writeCursor(cursorLeft);
				continue;
			}
			if (notes.length === 0) {
				await restart();
				break;
			}
			const queryDuration = dependencies.monotonicNow() - queryStarted;
			if (queryDuration > 5000 || notes.length > 5000) {
				limit = Math.floor(limit * 0.5);
			} else if (queryDuration < 1000 && notes.length < 1000) {
				limit = Math.floor(limit * 1.5);
			}
			limit = Math.min(5000, Math.max(10, limit));
			const ids = notes.filter(note => note.isRemovable).map(note => note.id);
			if (ids.length) {
				try {
					await dependencies.deleteNotes(ids);
					for (const id of ids) {
						const time = dependencies.createdAtFromId(id);
						stats.oldest = stats.oldest === null ? time : Math.min(stats.oldest, time);
						stats.newest = stats.newest === null ? time : Math.max(stats.newest, time);
					}
					stats.deletedCount += ids.length;
				} catch (error) {
					if (!dependencies.errorCode(error)?.startsWith('23')) {
						throw error;
					}
					transientErrors++;
					job?.log('Integrity violation while deleting a remote note batch; continuing.');
				}
			}
			cursorLeft = notes.filter(note => note.isBase).reduce((max, note) => note.id > max ? note.id : max, cursorLeft);
			await dependencies.writeCursor(cursorLeft);
			job?.log(`Deleted ${ids.length} remote notes`);
			await dependencies.sleep(Math.min(5000, queryDuration));
		}
		return { ...stats, cursor: cursorLeft === '0' ? null : cursorLeft, skipped: false, transientErrors };
	};
}

export { createDailyCleanup } from './daily-cleanup.js';
export type { DailyCleanupDependencies } from './daily-cleanup.js';
