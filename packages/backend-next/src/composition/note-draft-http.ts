/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { DraftError, createNoteDrafts, renderDraft } from '../modules/note-draft/public.js';
import { readNotePlan } from '../modules/note/public.js';
import { createNoteDraftEndpoints } from '../http/note-draft-api.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createApiRateLimiter } from '../platform/api-rate-limit.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createNoteDraftStore } from '../platform/database/note-drafts.js';
import { createIdCodec } from '../platform/id-codec.js';
import { ipRateActor } from './flash-http.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
import type { NoteFactsReader } from '../modules/note/public.js';

export function createNoteDraftHttp(resources: RuntimeResources, config: RuntimeConfig, reader: NoteFactsReader) {
	const codec = createIdCodec(config.id);
	const store = createNoteDraftStore(resources.dataSource.manager, resources.roleMaterials, codec.createdAtFromId);
	const consume = createApiRateLimiter(resources.redis);
	const pending = new Set<Promise<void>>();
	const scheduling = resources.scheduledNotes;
	const limit = async (operation: 'create' | 'update', actor: string, factor: number) => {
		const exceeded = await consume({ key: `notes/drafts/${operation}`, duration: 3600000, max: 300 }, actor, factor);
		if (exceeded) {
			throw new DraftError('rateLimit', exceeded);
		}
	};
	const application = createNoteDrafts({
		...store,
		now: Date.now,
		newId: codec.newId,
		async limit(operation, userId) {
			if (process.env.NODE_ENV !== 'production') {
				return;
			}
			const policies = await store.readPolicies(userId, Date.now());
			await limit(operation, userId, policies.rateLimitFactor);
		},
		async render(drafts, now) {
			const { userId } = drafts[0];
			const roots = drafts.flatMap(draft => [
				...(draft.replyId ? [{ id: draft.replyId, detail: false }] : []),
				...(draft.renoteId ? [{ id: draft.renoteId, detail: true }] : []),
			]);
			// A page can include independent Note graphs, each with the usual depth bound.
			const notes = await readNotePlan(roots, reader.readNotes, { maxDepth: 64, maxNotes: 256 * drafts.length });
			const materials = await reader.readMaterials(notes, userId, now, {
				userId,
				fileIds: drafts.flatMap(draft => draft.fileIds),
				channelIds: drafts.flatMap(draft => draft.channelId ? [draft.channelId] : []),
			});
			return drafts.map(draft => renderDraft(draft, materials, codec.createdAtFromId(draft.id), now));
		},
		startScheduling(operation, draft) {
			const add = async () => {
				if (draft.isActuallyScheduled && draft.scheduledAt !== null) {
					await scheduling.schedule(draft.id, draft.scheduledAt);
				}
			};
			const change = operation === 'create' ? add() : scheduling.clear(draft.id).then(() => operation === 'update' ? add() : undefined);
			const work = change.catch(error => {
				try {
					resources.logger.error('note-draft.schedule-failed', { error, operation, draftId: draft.id });
				} catch { /* Diagnostics must not prevent HTTP work from draining. */ }
			});
			pending.add(work);
			void work.then(() => pending.delete(work));
		},
	});
	return {
		app: createApiEndpoints({
			endpoints: createNoteDraftEndpoints(application, async (operation, ip) => {
				if (ip !== undefined && config.enableIpRateLimit !== false) {
					await limit(operation, ipRateActor(ip), 1);
				}
			}),
			authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger),
			logger: resources.logger,
		}),
		async idle() {
			while (pending.size > 0) {
				await Promise.all(pending);
			}
		},
	};
}
