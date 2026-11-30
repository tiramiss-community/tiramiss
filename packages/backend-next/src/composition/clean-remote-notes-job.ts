/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { setTimeout } from 'node:timers/promises';
import { createCleanRemoteNotes } from '../modules/maintenance/public.js';
import { createRemoteNoteCleanupStore } from '../platform/database/remote-note-cleanup.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export const REMOTE_NOTE_CLEANUP_CURSOR = 'cleanRemoteNotes:cursor';

export function createCleanRemoteNotesHandler(resources: Pick<RuntimeResources, 'dataSource' | 'redis' | 'meta'>, config: Pick<RuntimeConfig, 'id'>) {
	const ids = createIdCodec(config.id);
	return createCleanRemoteNotes({
		...createRemoteNoteCleanupStore(resources.dataSource),
		async readSettings() {
			const meta = await resources.meta.fetch();
			return {
				enabled: meta.enableRemoteNotesCleaning,
				expiryDays: meta.remoteNotesCleaningExpiryDaysForEachNotes,
				maxDurationMs: meta.remoteNotesCleaningMaxProcessingDurationInMinutes * 60000,
			};
		},
		readCursor: () => resources.redis.get(REMOTE_NOTE_CLEANUP_CURSOR),
		async writeCursor(value) {
			if (value === null) {
				await resources.redis.del(REMOTE_NOTE_CLEANUP_CURSOR);
			} else {
				await resources.redis.set(REMOTE_NOTE_CLEANUP_CURSOR, value);
			}
		},
		now: Date.now, monotonicNow: () => performance.now(), ...ids,
		sleep: async ms => {
			if (process.env.NODE_ENV !== 'test') {
				await setTimeout(ms);
			}
		},
	});
}
