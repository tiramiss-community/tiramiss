/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiAnnouncement, MiUser } from 'backend-upstream/entities';
import { createAnnouncementAdminDelete, AdminAnnouncementMissing } from '../modules/announcement/admin-delete.js';
import { appendModerationLog } from '../platform/database/moderation-log.js';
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

export function createAnnouncementsHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger' | 'postingStream' | 'clearAnnouncementArchive'>, config: RuntimeConfig) {
	const ids = createIdCodec(config.id);
	const publisher = createAnnouncementPublisher(userId => resources.postingStream.main(userId, 'readAllAnnouncements'), resources.logger);
	const application = createAnnouncements({
		...createAnnouncementStore(resources.dataSource.manager),
		newId: () => ids.newId(Date.now()), createdAtFromId: ids.createdAtFromId, idFromDate: ids.newId, now: () => new Date(),
		readAll: publisher.publish,
	});
	const pending = new Set<Promise<void>>();
	const adminDelete = createAnnouncementAdminDelete({
		async readActor(userId, now) {
			return roleAccessFacts(userId, await readRoleAuthorizationFacts(resources.dataSource.manager, userId, ids.createdAtFromId), now);
		},
		find: id => resources.dataSource.getRepository(MiAnnouncement).findOneBy({ id }),
		async remove(id) {
			await resources.dataSource.getRepository(MiAnnouncement).delete(id);
		},
		clearArchive: (id, date) => resources.clearAnnouncementArchive(id, date),
		findUser: id => resources.dataSource.getRepository(MiUser).findOneOrFail({ where: { id }, select: { username: true, host: true } }),
		audit(entry) {
			// The pinned service starts its audit after deletion/cancellation without awaiting it.
			const work = appendModerationLog(resources.dataSource.manager, entry, ids.newId).catch(error => {
				try {
					resources.logger.error('announcement.audit-failed', { error });
				} catch { /* Diagnostics cannot change saved state or prevent draining. */ }
			});
			pending.add(work);
			void work.then(() => pending.delete(work));
		},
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
		}, {
			name: 'admin/announcements/delete', access: { requireCredential: true, requireModerator: true, kind: 'write:admin:announcements' },
			handle: (access, input) => adminDelete(access, input, Date.now()),
			errors: error => error instanceof AdminAnnouncementMissing ? { code: error.code, id: error.id, message: error.message } : undefined,
		}], logger: resources.logger,
	});
	return { app, async idle() {
		await publisher.idle();
		while (pending.size) {
			await Promise.all([...pending]);
		}
	} };
}
