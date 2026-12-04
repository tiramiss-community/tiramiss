/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Brackets } from 'typeorm';
import { MiAnnouncement, MiAnnouncementRead } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { AnnouncementAdminListQuery } from '../../modules/announcement/admin-list.js';

export function createAnnouncementAdminListReader(manager: EntityManager) {
	return async ({ status, userId, now, page, limit }: AnnouncementAdminListQuery) => {
		const query = manager.getRepository(MiAnnouncement).createQueryBuilder('announcement');
		if (status === 'archived') {
			query.andWhere(new Brackets(q => q.where('announcement.isActive = false').orWhere('announcement.autoArchiveAt <= :now', { now })));
		} else if (status === 'active') {
			query.andWhere('announcement.isActive = true').andWhere(new Brackets(q => q.where('announcement.autoArchiveAt IS NULL').orWhere('announcement.autoArchiveAt > :now', { now })));
		}
		if (userId) {
			query.andWhere('announcement.userId = :userId', { userId });
		} else {
			query.andWhere('announcement.userId IS NULL');
		}
		if (page.sinceId) {
			query.andWhere('announcement.id > :sinceId', { sinceId: page.sinceId });
		}
		if (page.untilId) {
			query.andWhere('announcement.id < :untilId', { untilId: page.untilId });
		}
		const rows = await query.orderBy('announcement.id', page.order).limit(limit).getMany();
		if (rows.length === 0) {
			return [];
		}
		const counts = await manager.getRepository(MiAnnouncementRead).createQueryBuilder('read')
			.select('read.announcementId', 'announcementId').addSelect('COUNT(*)', 'reads')
			.where('read.announcementId IN (:...ids)', { ids: rows.map(row => row.id) })
			.groupBy('read.announcementId').getRawMany<{ announcementId: string; reads: string }>();
		const reads = new Map(counts.map(row => [row.announcementId, Number(row.reads)]));
		return rows.map(row => ({ ...row, reads: reads.get(row.id) ?? 0 }));
	};
}
