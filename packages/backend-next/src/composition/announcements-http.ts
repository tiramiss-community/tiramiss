/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createAnnouncementAdminList } from '../modules/announcement/admin-list.js';
import { roleAccessFacts } from '../modules/role/public.js';
import { createAnnouncementAdminListReader } from '../platform/database/announcement-admin-list.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { createAnnouncements } from '../modules/announcement/public.js';
import { createAnnouncementEndpoints } from '../http/announcements-api.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createAnnouncementStore } from '../platform/database/announcements.js';
import { createAnnouncementPublisher } from '../platform/announcement-publisher.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createAnnouncementsHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger' | 'postingStream'>, config: RuntimeConfig) {
	const ids = createIdCodec(config.id);
	const publisher = createAnnouncementPublisher(userId => resources.postingStream.main(userId, 'readAllAnnouncements'), resources.logger);
	const application = createAnnouncements({
		...createAnnouncementStore(resources.dataSource.manager),
		newId: () => ids.newId(Date.now()), createdAtFromId: ids.createdAtFromId, idFromDate: ids.newId, now: () => new Date(),
		readAll: publisher.publish,
	});
	const adminList = createAnnouncementAdminList({
		list: createAnnouncementAdminListReader(resources.dataSource.manager),
		idFromDate: ids.newId, createdAtFromId: ids.createdAtFromId,
		async readActor(userId, now) {
			return roleAccessFacts(userId, await readRoleAuthorizationFacts(resources.dataSource.manager, userId, ids.createdAtFromId), now);
		},
	});
	const app = createApiEndpoints({
		authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger),
		endpoints: [...createAnnouncementEndpoints(application), {
			name: 'admin/announcements/list', access: { requireCredential: true, requireModerator: true, kind: 'read:admin:announcements' },
			handle: (access, input) => adminList(access, input, Date.now()),
		}], logger: resources.logger,
	});
	return { app, idle: publisher.idle };
}
