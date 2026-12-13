/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiUser } from 'backend-upstream/entities';
import { createRemoteUsers } from './remote-users.js';
import { createRemotePerson, punyHost } from '../modules/federation/public.js';
import { createPageReader } from '../modules/page/public.js';
import { renderDetailedUser } from '../modules/user-detail/public.js';
import { createNoteReader } from '../platform/database/note-reader.js';
import { createPageStore } from '../platform/database/pages.js';
import { createDetailedUserStore } from '../platform/database/user-detail.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { MiDetailedUserReader } from '../modules/user-detail/public.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createUserDetailReader(resources: RuntimeResources, config: RuntimeConfig): MiDetailedUserReader & { idle(): Promise<void> } {
	const manager = resources.dataSource.manager;
	const users = manager.getRepository(MiUser);
	const ids = createIdCodec(config.id);
	const media = { ...config.noteMedia, url: config.url, createdAtFromId: ids.createdAtFromId };
	const remote = createRemoteUsers(resources, config);
	const pageStore = createPageStore(manager, media);
	const pages = createPageReader({
		...pageStore,
		writeFailed: (error, pageId) => resources.logger.error('page.content-write-failed', { error, pageId }),
	});
	const authority = punyHost(config.url);

	async function fetchPerson(uri: string) {
		// Source's stored lookup recognizes configured base URL paths by their final segment.
		const where = uri.startsWith(`${config.url}/`) ? { id: uri.split('/').at(-1)! } : { uri };
		return (await users.findOne({ where, select: { id: true } }))?.id ?? null;
	}

	const store = createDetailedUserStore(manager, {
		url: config.url,
		createdAtFromId: ids.createdAtFromId,
		newId: ids.newId,
		emojis: resources.actorEmojis,
		notes: createNoteReader(manager, resources.reactionsRedis, media, resources.actorEmojis),
		fetchPerson,
		async resolvePerson(uri) {
			const existing = await fetchPerson(uri);
			if (existing !== null || punyHost(uri) === authority) {
				return existing;
			}
			return (await createRemotePerson(remote, uri, Date.now, ids.newId)).id;
		},
		async readPage(pageId, viewerId, now) {
			const row = await pageStore.findPage({ pageId });
			if (!row) {
				throw new Error(`Pinned page ${pageId} is missing`);
			}
			return pages.pack(row, viewerId, now);
		},
	});

	return {
		async readOne(userId, viewerId, now) {
			return renderDetailedUser(await store.readOne(userId, viewerId, now), now);
		},
		async readMany(userIds, viewerId, now) {
			return (await store.readMany(userIds, viewerId, now)).map(materials => renderDetailedUser(materials, now));
		},
		idle: pages.idle,
	};
}
