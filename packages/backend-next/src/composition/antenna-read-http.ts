/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiUser } from 'backend-upstream/entities';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { AntennaError } from '../modules/antenna/public.js';
import { createAntennaRead } from '../modules/antenna/read.js';
import { createAntennaActivityTransactions, createAntennaReadStore } from '../platform/database/antenna-read.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { ApiEndpointsOptions } from '../http/api-endpoint.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createAntennaReadHttp(resources: RuntimeResources, config: RuntimeConfig, authenticate: ApiEndpointsOptions['authenticate']) {
	const { manager } = resources.dataSource;
	const codec = createIdCodec(config.id);
	const pending = new Set<Promise<void>>();
	const timelineKey = (id: string) => `list:antennaTimeline:${id}`;

	const execute = createAntennaRead({
		...createAntennaReadStore(manager, resources.reactionsRedis, { ...config.noteMedia, url: config.url, createdAtFromId: codec.createdAtFromId }, async () => (await resources.meta.fetch()).blockedHosts, resources.actorEmojis),
		readActor: id => manager.getRepository(MiUser).findOneByOrFail({ id }),
		readList: id => resources.timelinesRedis.lrange(timelineKey(id), 0, -1),
		async removeCandidate(id, noteId) {
			await resources.timelinesRedis.lrem(timelineKey(id), 1, noteId);
		},
		activityTransactions: createAntennaActivityTransactions(resources.dataSource),
		publishActivation: row => resources.publishInternalEvent('antennaUpdated', row),
		trackActivity(activity) {
			const work = activity.catch(error => {
				try {
					resources.logger.error('antenna.activity-failed', { error });
				} catch { /* Diagnostics cannot change an accepted read. */ }
			});
			pending.add(work);
			void work.then(() => pending.delete(work));
		},
		newId: codec.newId,
		now: Date.now,
	});

	return {
		app: createApiEndpoints({
			authenticate, logger: resources.logger,
			endpoints: (['notes', 'remove-note'] as const).map(operation => ({
				name: `antennas/${operation}`,
				access: { requireCredential: true, kind: operation === 'notes' ? 'read:account' : 'write:account' },
				handle: (access, input) => execute(operation, access, input),
				errors: error => error instanceof AntennaError ? {
					code: error.code, id: error.id, message: error.message, kind: error.code === 'YOUR_ACCOUNT_MOVED' ? 'permission' : 'client',
				} : undefined,
			})),
		}),
		async idle() {
			while (pending.size) {
				await Promise.all([...pending]);
			}
		},
	};
}
