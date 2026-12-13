/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiMuting, MiRenoteMuting } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { MiUserMuteListPorts } from '../../modules/user-mute/list.js';
import type { MuteKind } from '../../modules/user-mute/public.js';

export function createUserMuteListStore(manager: EntityManager): Pick<MiUserMuteListPorts, 'readPage' | 'readMute'> {
	const repository = (kind: MuteKind) => manager.getRepository<MiMuting | MiRenoteMuting>(kind === 'mute' ? MiMuting : MiRenoteMuting);

	return {
		async readPage(kind, userId, pagination, limit) {
			const query = repository(kind).createQueryBuilder('muting')
				.where('muting.muterId = :userId', { userId })
				.orderBy('muting.id', pagination.order)
				.limit(limit);
			if (pagination.sinceId) {
				query.andWhere('muting.id > :sinceId', { sinceId: pagination.sinceId });
			}
			if (pagination.untilId) {
				query.andWhere('muting.id < :untilId', { untilId: pagination.untilId });
			}
			return query.getMany();
		},
		readMute: (kind, id) => repository(kind).findOneByOrFail({ id }),
	};
}
