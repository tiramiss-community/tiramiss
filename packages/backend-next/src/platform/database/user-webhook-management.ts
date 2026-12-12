/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiUser, MiWebhook } from 'backend-upstream/entities';
import { createTransactionRunner } from './transaction-runner.js';
import type { DataSource, EntityManager } from 'typeorm';
import type { UserWebhook, UserWebhookCreation, UserWebhookStore } from '../../modules/user-webhook/public.js';

export function createUserWebhookStore(source: DataSource, readLimit: (manager: EntityManager, userId: string) => Promise<number>): UserWebhookStore {
	const { manager } = source;
	const webhooks = manager.getRepository(MiWebhook);
	return {
		async readActor(id) {
			const { isSuspended } = await manager.getRepository(MiUser).findOneByOrFail({ id });
			return { isSuspended, isModerator: false, isAdministrator: false };
		},
		create: createTransactionRunner<UserWebhookCreation>(source, (transaction, { assertActive }) => {
			const rows = transaction.getRepository(MiWebhook);
			return {
				async lockOwner(userId) {
					assertActive();
					// This lock serializes creators and remains compatible with FK checks on the owner.
					await transaction.getRepository(MiUser).createQueryBuilder('owner').select('owner.id')
						.where({ id: userId }).setLock('for_no_key_update').getOneOrFail();
				},
				count(userId) {
					assertActive();
					return rows.countBy({ userId });
				},
				readLimit(userId) {
					assertActive();
					return readLimit(transaction, userId);
				},
				async insert(row) {
					assertActive();
					const inserted = await rows.createQueryBuilder().insert().values(row).returning('*').execute();
					return (inserted.raw as UserWebhook[])[0];
				},
			};
		// A waiter must see the previous creator's committed insert after acquiring the owner lock.
		}, 'READ COMMITTED'),
		list: userId => webhooks.findBy({ userId }),
		find: (id, userId) => webhooks.findOneBy({ id, userId }),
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
