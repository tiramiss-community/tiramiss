/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { In } from 'typeorm';
import { MiNote } from 'backend-upstream/entities';
import { channelCatalogOperations, channelCatalogRequiresCredential, createChannelCatalog } from '../modules/channel/catalog.js';
import { createChannelManagement, ChannelError } from '../modules/channel/public.js';
import { readNotePlan, renderNote } from '../modules/note/public.js';
import { noteFactsFromRow } from '../platform/database/note-reader.js';
import { createNoteReader } from '../platform/database/note-reader.js';
import { createChannelCatalogStore } from '../platform/database/channel-catalog.js';
import { createChannelManagementStore } from '../platform/database/channel-management.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createApiRateLimiter } from '../platform/api-rate-limit.js';
import { createIdCodec } from '../platform/id-codec.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { ipRateActor } from './flash-http.js';
import type { ApiEndpoint } from '../http/api-endpoint.js';
import type { ChannelPorts } from '../modules/channel/public.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
export function createChannelManagementHttp(resources: RuntimeResources, config: RuntimeConfig) {
	const ids = createIdCodec(config.id);
	const media = {
		url: config.url,
		...config.noteMedia,
		createdAtFromId: ids.createdAtFromId,
	};
	const store = createChannelManagementStore(resources.dataSource, media);
	const consume = createApiRateLimiter(resources.redis);

	async function limit(id: string, factor: number) {
		const exceeded = await consume(
			{
				key: 'channels/create',
				duration: 3600000,
				max: 10,
			},
			id,
			factor,
		);
		if (exceeded) {
			throw new ChannelError(
				'RATE_LIMIT_EXCEEDED',
				'd5826d14-3982-4d2e-8011-b9e9f02499ef',
				'Rate limit exceeded. Please try again later.',
				exceeded,
			);
		}
	}

	const reader = createNoteReader(
		resources.dataSource.manager,
		resources.reactionsRedis,
		media,
		resources.actorEmojis,
	);
	const managementPorts = {
		...store,
		limit,
		newId: () => ids.newId(Date.now()),
		async load(row, viewerId, detailed, now) {
			const materials = await store.load(row, viewerId, detailed, now);
			const existing = row.pinnedNoteIds.length
				? await resources.dataSource.manager.getRepository(MiNote).findBy({ id: In(row.pinnedNoteIds) })
				: [];
			if (!detailed) {
				return materials;
			}
			if (existing.length === 0) {
				return { ...materials, pinnedNotes: [] };
			}
			const roots = new Map(existing.map((note) => [note.id, noteFactsFromRow(note, ids.createdAtFromId)]));
			const plan = await readNotePlan(
				existing.map((note) => note.id),
				async (requested) => {
					const missing = requested.filter((id) => !roots.has(id));
					return [
						...requested.flatMap((id) => (roots.has(id) ? [roots.get(id)!] : [])),
						...(await reader.readNotes(missing)),
					];
				},
			);
			const noteMaterials = await reader.readMaterials(plan, viewerId, now);
			return {
				...materials,
				pinnedNotes: [...new Set(row.pinnedNoteIds)]
					.filter((id) => plan.has(id))
					.map((id) => renderNote(id, noteMaterials, viewerId, now)),
			};
		},
	} satisfies ChannelPorts;
	const application = createChannelManagement(managementPorts);
	const catalog = createChannelCatalog({
		...createChannelCatalogStore(resources.dataSource.manager),
		load: managementPorts.load,
		createdAtFromId: ids.createdAtFromId,
		idFromDate: ids.newId,
	});
	const catalogEndpoints = channelCatalogOperations.map<ApiEndpoint>(operation => {
		const requireCredential = channelCatalogRequiresCredential(operation);
		return {
			name: `channels/${operation}`,
			access: { requireCredential, ...(requireCredential ? { kind: 'read:channels' } : {}) },
			handle: (access, input) => catalog.execute(operation, access, input, Date.now()),
		};
	});
	return createApiEndpoints({
		authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger),
		logger: resources.logger,
		endpoints: (['create', 'update', 'show', 'favorite', 'unfavorite'] as const).map<ApiEndpoint>((operation) => ({
			name: `channels/${operation}`,
			access: {
				requireCredential: operation !== 'show',
				...(operation === 'show' ? {} : { kind: 'write:channels' }),
			},
			limitGuest:
				operation === 'create'
					? async (ip) => {
						if (ip !== undefined && config.enableIpRateLimit !== false) {
							await limit(ipRateActor(ip), 1);
						}
					}
					: undefined,
			handle: (access, input) => application.execute(operation, access, input, Date.now()),
			errors: (error) =>
				error instanceof ChannelError
					? {
						code: error.code,
						id: error.id,
						message: error.message,
						...(error.info ? { info: error.info } : {}),
						...(['YOUR_ACCOUNT_MOVED', 'ROLE_PERMISSION_DENIED'].includes(error.code)
							? { kind: 'permission' as const }
							: {}),
						...(error.code === 'RATE_LIMIT_EXCEEDED' ? { status: 429 } : {}),
					}
					: undefined,
		})).concat(catalogEndpoints),
	});
}
