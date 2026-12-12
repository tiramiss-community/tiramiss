/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { In } from 'typeorm';
import { MiBlocking, MiChannel, MiDriveFile, MiFollowing, MiNote, MiNoteDraft, MiUser } from 'backend-upstream/entities';
import { AuthenticationFailed } from '../../modules/access/public.js';
import { evaluatePolicies, selectApplicableRoles } from '../../modules/role/public.js';
import { readMeta } from './meta.js';
import type { EntityManager } from 'typeorm';
import type { Draft, DraftContents } from '../../modules/note-draft/public.js';
import type { PaginationPlan } from '../../modules/shared/pagination.js';
import type { RoleMaterialReader } from '../role-material-cache.js';

export function createNoteDraftStore(manager: EntityManager, roles: RoleMaterialReader, createdAtFromId: (id: string) => number) {
	const drafts = manager.getRepository(MiNoteDraft);
	const users = manager.getRepository(MiUser);
	return {
		async readActor(id: string) {
			const user = await users.findOne({ where: { id }, select: { isSuspended: true, movedToUri: true } });
			if (user === null) {
				throw new AuthenticationFailed();
			}
			return user;
		},
		async readPolicies(id: string, now: number) {
			const [user, meta, definitions, assignments] = await Promise.all([
				users.findOneByOrFail({ id }), readMeta(manager), roles.readRoles(), roles.readAssignments(id),
			]);
			const applicable = selectApplicableRoles(definitions, assignments, {
				userId: id, host: user.host, createdAtMs: createdAtFromId(id), isSuspended: user.isSuspended,
				isLocked: user.isLocked, isBot: user.isBot, isCat: user.isCat, isExplorable: user.isExplorable,
				followersCount: user.followersCount, followingCount: user.followingCount, notesCount: user.notesCount,
			}, now);
			return evaluatePolicies({ userId: id, roles: applicable, basePolicies: meta.policies, uploadLimitBytes: 0 });
		},
		count: (userId: string, scheduledOnly = false) => drafts.countBy(scheduledOnly ? { userId, isActuallyScheduled: true } : { userId }),
		readPage(userId: string, page: PaginationPlan, limit: number, scheduled?: boolean | null) {
			const query = drafts.createQueryBuilder('draft')
				.where('draft.userId = :userId', { userId })
				.orderBy('draft.id', page.order)
				.limit(limit);
			if (page.sinceId) {
				query.andWhere('draft.id > :sinceId', { sinceId: page.sinceId });
			}
			if (page.untilId) {
				query.andWhere('draft.id < :untilId', { untilId: page.untilId });
			}
			if (scheduled != null) {
				query.andWhere('draft.isActuallyScheduled = :scheduled', { scheduled });
			}
			return query.getMany();
		},
		find: (userId: string, id: string) => drafts.findOneBy({ id, userId }),
		async insert(draft: Draft): Promise<Draft> {
			await drafts.insert(draft);
			return drafts.findOneByOrFail({ id: draft.id });
		},
		async update(userId: string, id: string, patch: Partial<DraftContents>): Promise<Draft | null> {
			const result = await drafts.createQueryBuilder().update().set(patch).where({ id, userId }).returning('*').execute();
			return (result.raw[0] as Draft | undefined) ?? null;
		},
		async remove(userId: string, id: string): Promise<void> {
			await drafts.delete({ id, userId });
		},
		readVisibleUsers: (ids: string[]) => users.find({ where: { id: In(ids) }, select: { id: true } }),
		countOwnedFiles: (userId: string, ids: string[]) => manager.getRepository(MiDriveFile).countBy({ userId, id: In(ids) }),
		readNote: (id: string) => manager.getRepository(MiNote).findOneBy({ id }),
		isBlocking: (blockerId: string, blockeeId: string) => manager.getRepository(MiBlocking).existsBy({ blockerId, blockeeId }),
		isFollowing: (followerId: string, followeeId: string) => manager.getRepository(MiFollowing).existsBy({ followerId, followeeId }),
		readChannel: (id: string, includeArchived: boolean) => manager.getRepository(MiChannel).findOneBy(includeArchived ? { id } : { id, isArchived: false }),
	};
}
