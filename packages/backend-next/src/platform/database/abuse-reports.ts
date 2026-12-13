/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiAbuseUserReport, MiUser } from 'backend-upstream/entities';
import { IsNull, Not } from 'typeorm';
import type { EntityManager } from 'typeorm';
import type { MiAbuseReportFacts, MiAbuseReportListInput } from '../../modules/abuse-reports/public.js';
import type { PaginationPlan } from '../../modules/shared/pagination.js';

export function createAbuseReportStore(manager: EntityManager) {
	const repository = manager.getRepository(MiAbuseUserReport);
	return {
		async insert(row: MiAbuseReportFacts & { id: string }) {
			await repository.insert(row);
			return repository.findOneByOrFail({ id: row.id });
		},
		find: (id: string) => repository.findOneBy({ id }),
		findOrFail: (id: string) => repository.findOneByOrFail({ id }),
		async updateNote(id: string, moderationNote: string | undefined) {
			await repository.update(id, { moderationNote });
		},
		async markForwarded(id: string) {
			await repository.update(id, { forwarded: true });
		},
		readForwardTarget: (id: string) => manager.getRepository(MiUser).findOneOrFail({
			where: { id },
			select: { uri: true, inbox: true },
		}),
		async list(input: MiAbuseReportListInput, page: PaginationPlan) {
			const query = repository.createQueryBuilder('report');
			if (page.sinceId) {
				query.andWhere('report.id > :sinceId', { sinceId: page.sinceId });
			}
			if (page.untilId) {
				query.andWhere('report.id < :untilId', { untilId: page.untilId });
			}
			if (input.state === 'resolved' || input.state === 'unresolved') {
				query.andWhere({ resolved: input.state === 'resolved' });
			}
			if (input.reporterOrigin !== 'combined') {
				query.andWhere({ reporterHost: input.reporterOrigin === 'local' ? IsNull() : Not(IsNull()) });
			}
			if (input.targetUserOrigin !== 'combined') {
				query.andWhere({ targetUserHost: input.targetUserOrigin === 'local' ? IsNull() : Not(IsNull()) });
			}
			return query.orderBy('report.id', page.order).limit(input.limit).getMany();
		},
	};
}
