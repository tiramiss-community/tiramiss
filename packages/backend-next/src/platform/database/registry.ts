/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiRegistryItem, MiUser } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { RegistryIdentity, RegistryPorts, RegistryRow } from '../../modules/registry/public.js';

export function createRegistryStore(manager: EntityManager): Pick<RegistryPorts, 'readActor' | 'find' | 'all' | 'keys' | 'save' | 'remove'> {
	const items = manager.getRepository(MiRegistryItem);

	function query(identity: RegistryIdentity) {
		const query = items.createQueryBuilder('item')
			.where(identity.domain === null ? 'item.domain IS NULL' : 'item.domain = :domain', { domain: identity.domain })
			.andWhere('item.userId = :userId', { userId: identity.userId })
			.andWhere('item.scope = :scope', { scope: identity.scope });
		if (identity.key !== undefined) {
			query.andWhere('item.key = :key', { key: identity.key });
		}
		return query;
	}

	return {
		async readActor(userId) {
			const actor = await manager.getRepository(MiUser).findOneByOrFail({ id: userId });
			return { isSuspended: actor.isSuspended, isModerator: false, isAdministrator: false };
		},
		find: identity => query(identity).getMany(),
		async all(userId) {
			const rows = await items.find({ where: { userId }, select: { scope: true, domain: true } });
			return rows.map(({ scope, domain }) => ({ scope, domain }));
		},
		async keys(identity) {
			return (await query(identity).select('item.key').getMany()).map(item => item.key);
		},
		async save(row, existing) {
			// Registry JSON is an opaque value, not a TypeORM deep-partial object.
			const value = row.value as MiRegistryItem['value'];
			if (existing) {
				await items.update(row.id, { updatedAt: row.updatedAt, value });
			} else {
				await items.insert({ ...row, value } as RegistryRow & { value: MiRegistryItem['value'] });
			}
		},
		async remove(identity) {
			await items.createQueryBuilder().delete()
				.where(identity.domain === null ? 'domain IS NULL' : 'domain = :domain', { domain: identity.domain })
				.andWhere('userId = :userId', { userId: identity.userId })
				.andWhere('scope = :scope', { scope: identity.scope })
				.andWhere('key = :key', { key: identity.key }).execute();
		},
	};
}
