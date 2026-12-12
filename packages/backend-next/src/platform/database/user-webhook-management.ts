/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiUser, MiWebhook } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { UserWebhook, UserWebhookStore } from '../../modules/user-webhook/public.js';

export function createUserWebhookStore(manager: EntityManager): UserWebhookStore {
	const webhooks = manager.getRepository(MiWebhook);
	return {
		async readActor(id) {
			const { isSuspended } = await manager.getRepository(MiUser).findOneByOrFail({ id });
			return { isSuspended, isModerator: false, isAdministrator: false };
		},
		count: userId => webhooks.countBy({ userId }),
		list: userId => webhooks.findBy({ userId }),
		find: (id, userId) => webhooks.findOneBy({ id, userId }),
		async insert(row) {
			const inserted = await webhooks.createQueryBuilder().insert().values(row).returning('*').execute();
			return (inserted.raw as UserWebhook[])[0];
		},
		async update(id, userId, changes) {
			const owner = { id, userId };
			// TypeORM rejects an empty SET. The source checks ownership before it can raise that error.
			if (Object.values(changes).every(value => value === undefined) && !await webhooks.existsBy(owner)) {
				return null;
			}
			const updated = await webhooks.createQueryBuilder().update().set(changes).where(owner).returning('*').execute();
			return (updated.raw as UserWebhook[])[0] ?? null;
		},
		async delete(id, userId) {
			const deleted = await webhooks.createQueryBuilder().delete().where({ id, userId }).returning('*').execute();
			return (deleted.raw as UserWebhook[])[0] ?? null;
		},
	};
}
