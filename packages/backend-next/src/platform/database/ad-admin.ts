/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiAd } from 'backend-upstream/entities';
import { planPagination } from '../../modules/shared/pagination.js';
import type { EntityManager } from 'typeorm';
import type { AdAdminPorts } from '../../modules/ad/admin.js';

export function createAdAdminStore(manager: EntityManager, idFromDate: (atMs: number) => string): Pick<AdAdminPorts, 'insert' | 'find' | 'update' | 'delete' | 'list'> {
	const repository = () => manager.getRepository(MiAd);
	return {
		async insert(row) {
			await repository().insert(row);
			return repository().findOneByOrFail({ id: row.id });
		},
		find: id => repository().findOneBy({ id }),
		async update(id, patch) {
			// TypeORM rejects an empty SET just as the pinned endpoint does for an ID-only update.
			await repository().update(id, patch);
			return repository().findOneByOrFail({ id });
		},
		async delete(id) {
			await repository().delete({ id });
		},
		async list(input, atMs) {
			const plan = planPagination(input, idFromDate);
			const query = repository().createQueryBuilder('ad').orderBy('ad.id', plan.order);
			if (plan.sinceId) {
				query.andWhere('ad.id > :sinceId', { sinceId: plan.sinceId });
			}
			if (plan.untilId) {
				query.andWhere('ad.id < :untilId', { untilId: plan.untilId });
			}
			if (input.publishing === true) {
				query.andWhere('ad.expiresAt > :now', { now: new Date(atMs) }).andWhere('ad.startsAt <= :now', { now: new Date(atMs) });
			} else if (input.publishing === false) {
				// Preserve the source OR precedence: future-starting ads can escape cursor bounds.
				query.andWhere('ad.expiresAt <= :now', { now: new Date(atMs) }).orWhere('ad.startsAt > :now', { now: new Date(atMs) });
			}
			return query.limit(input.limit).getMany();
		},
	};
}
