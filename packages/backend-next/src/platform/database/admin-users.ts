/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiRole, MiRoleAssignment, MiSignin, MiUser, MiUserIp, MiUserProfile } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { MiAdminUserListInput } from '../../modules/admin-users/public.js';

const listOrder = {
	'+follower': ['user.followersCount', 'DESC'],
	'-follower': ['user.followersCount', 'ASC'],
	'+createdAt': ['user.id', 'DESC'],
	'-createdAt': ['user.id', 'ASC'],
	'+updatedAt': ['user.updatedAt', 'DESC', 'NULLS LAST'],
	'-updatedAt': ['user.updatedAt', 'ASC', 'NULLS FIRST'],
	'+lastActiveDate': ['user.lastActiveDate', 'DESC', 'NULLS LAST'],
	'-lastActiveDate': ['user.lastActiveDate', 'ASC', 'NULLS FIRST'],
} as const;

export function createAdminUserStore(manager: EntityManager) {
	const users = manager.getRepository(MiUser);
	const profiles = manager.getRepository(MiUserProfile);
	return {
		async findByEmail(email: string) {
			const profile = await profiles.findOne({ where: { email }, select: { userId: true } });
			return profile?.userId ?? null;
		},
		async readDetails(userId: string) {
			const [user, profile] = await Promise.all([
				users.findOne({ where: { id: userId }, select: { isSuspended: true, isHibernated: true, lastActiveDate: true } }),
				profiles.findOne({
					where: { userId },
					select: {
						email: true, emailVerified: true, followedMessage: true, autoAcceptFollowed: true,
						noCrawle: true, preventAiLearning: true, alwaysMarkNsfw: true, autoSensitive: true,
						carefulBot: true, injectFeaturedNote: true, receiveAnnouncementEmail: true,
						mutedWords: true, mutedInstances: true, notificationRecieveConfig: true, moderationNote: true,
					},
				}),
			]);
			if (user === null || profile === null) {
				return null;
			}
			return {
				email: profile.email,
				emailVerified: profile.emailVerified,
				followedMessage: profile.followedMessage,
				autoAcceptFollowed: profile.autoAcceptFollowed,
				noCrawle: profile.noCrawle,
				preventAiLearning: profile.preventAiLearning,
				alwaysMarkNsfw: profile.alwaysMarkNsfw,
				autoSensitive: profile.autoSensitive,
				carefulBot: profile.carefulBot,
				injectFeaturedNote: profile.injectFeaturedNote,
				receiveAnnouncementEmail: profile.receiveAnnouncementEmail,
				mutedWords: profile.mutedWords,
				mutedInstances: profile.mutedInstances,
				notificationRecieveConfig: profile.notificationRecieveConfig,
				moderationNote: profile.moderationNote,
				isSuspended: user.isSuspended,
				isHibernated: user.isHibernated,
				lastActiveDate: user.lastActiveDate,
			};
		},
		readIps(userId: string) {
			return manager.getRepository(MiUserIp).find({
				where: { userId }, order: { id: 'DESC' }, take: 30,
			});
		},
		async readSignins(userId: string) {
			const rows = await manager.getRepository(MiSignin).findBy({ userId });
			return rows.map(({ id, userId, ip, headers, success }) => ({ id, userId, ip, headers, success }));
		},
		async listIds(input: MiAdminUserListInput, now: number) {
			const query = users.createQueryBuilder('user').select('user.id');
			switch (input.state) {
				case 'available':
					query.andWhere('user.isSuspended = FALSE');
					break;
				case 'alive':
					query.andWhere('user.updatedAt > :date', { date: new Date(now - 5 * 86400000) });
					break;
				case 'suspended':
					query.andWhere('user.isSuspended = TRUE');
					break;
				case 'admin':
				case 'moderator':
				case 'adminOrModerator': {
					// The listing matches stored assignments, including expired ones and excluding implicit root/conditional membership.
					const condition = {
						admin: 'role.isAdministrator = TRUE',
						moderator: 'role.isModerator = TRUE',
						adminOrModerator: 'role.isAdministrator = TRUE OR role.isModerator = TRUE',
					}[input.state];
					const assigned = await manager.getRepository(MiRoleAssignment).createQueryBuilder('assignment')
						.select('assignment.userId', 'userId').distinct(true)
						.innerJoin(MiRole, 'role', 'role.id = assignment.roleId')
						.where(condition).getRawMany<{ userId: string }>();
					if (assigned.length === 0) {
						return [];
					}
					query.andWhere('user.id = ANY(:userIds)', { userIds: assigned.map(row => row.userId) });
					break;
				}
			}
			if (input.origin === 'local') {
				query.andWhere('user.host IS NULL');
			} else if (input.origin === 'remote') {
				query.andWhere('user.host IS NOT NULL');
			}
			if (input.username) {
				const escaped = input.username.toLowerCase().replace(/([\\%_])/g, '\\$1');
				query.andWhere('user.usernameLower LIKE :username', { username: `${escaped}%` });
			}
			if (input.hostname) {
				query.andWhere('user.host = :hostname', { hostname: input.hostname.toLowerCase() });
			}

			const [field, direction, nulls] = listOrder[input.sort ?? '-createdAt'];
			query.orderBy(field, direction, nulls);
			return (await query.limit(input.limit).offset(input.offset).getMany()).map(user => user.id);
		},
	};
}
