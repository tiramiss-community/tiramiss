/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createUserPins } from '../modules/user-pins/public.js';
import { readNotePlan, renderNote } from '../modules/note/public.js';
import { createUserPinEndpoints } from '../http/user-pins-api.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createNoteReader } from '../platform/database/note-reader.js';
import { readFromPrimary } from '../platform/database/primary-read.js';
import { createUserPinStore, createUserPinTransactions } from '../platform/database/user-pins.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createUserPinsHttp(resources: RuntimeResources, config: RuntimeConfig) {
	const { dataSource, logger } = resources;
	const ids = createIdCodec(config.id);
	const pending = new Set<Promise<void>>();
	const changePin = createUserPins({
		pinTransactions: createUserPinTransactions(dataSource, ids.createdAtFromId, () => Date.now()),
		readActor: id => readFromPrimary(dataSource, primary => createUserPinStore(primary).readActor(id)),
		readOwnNote: (userId, noteId) => readFromPrimary(dataSource, primary => createUserPinStore(primary).readOwnNote(userId, noteId)),
		removePin: createUserPinStore(dataSource.manager).removePin,
		newId: () => ids.newId(Date.now()),
		startDelivery(change) {
			const work = resources.deliverPinnedChange(change).catch(error => {
				logger.error('pin-delivery.failed', { ...change, error });
			});
			pending.add(work);
			void work.then(() => pending.delete(work), () => pending.delete(work));
		},
		readResponse: (userId, now) => readFromPrimary(dataSource, async primary => {
			const pinIds = await createUserPinStore(primary).readPinIds(userId);
			if (pinIds.length === 0) {
				return { id: userId, pinnedNoteIds: [], pinnedNotes: [] };
			}
			const reader = createNoteReader(primary, resources.reactionsRedis, { ...config.noteMedia, url: config.url, createdAtFromId: ids.createdAtFromId }, resources.actorEmojis);
			const notes = await readNotePlan(pinIds, reader.readNotes);
			const existingPinIds = pinIds.filter(id => notes.has(id));
			const materials = await reader.readMaterials(notes, userId, now);
			// The remaining MeDetailed fields belong to the shared account response (#338).
			return { id: userId, pinnedNoteIds: existingPinIds, pinnedNotes: existingPinIds.map(id => renderNote(id, materials, userId, now)) };
		}),
	});
	return {
		app: createApiEndpoints({ authenticate: createTokenAuthenticator(dataSource.manager, logger), endpoints: createUserPinEndpoints(changePin), logger }),
		async idle() {
			await Promise.allSettled([...pending]);
		},
	};
}
