/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import {
	MiChannel,
	MiChannelFavorite,
	MiChannelFollowing,
	MiChannelMuting,
	MiDriveFile,
	MiUser,
} from 'backend-upstream/entities';
import { roleAccessFacts, selectApplicableRoles, evaluatePolicies } from '../../modules/role/public.js';
import { publicFileUrl } from '../../modules/drive/public.js';
import { readRoleAuthorizationFacts } from './role-authorization-facts.js';
import { readMeta } from './meta.js';
import { readFromPrimary } from './primary-read.js';
import type { DataSource } from 'typeorm';
import type { ChannelPorts, ChannelRow } from '../../modules/channel/public.js';
import type { DriveFileMediaOptions } from '../../modules/drive/files-public.js';
export function createChannelManagementStore(
	source: DataSource,
	media: DriveFileMediaOptions,
): Omit<ChannelPorts, 'newId' | 'limit'> {
	const manager = source.manager;
	const channels = manager.getRepository(MiChannel);
	const favorites = manager.getRepository(MiChannelFavorite);
	return {
		createdAtFromId: media.createdAtFromId,
		async readActor(id, now) {
			const facts = await readRoleAuthorizationFacts(manager, id, media.createdAtFromId);
			const access = roleAccessFacts(id, facts, now);
			const user = await manager.getRepository(MiUser).findOneByOrFail({ id });
			let policies: ReturnType<typeof evaluatePolicies> | undefined;
			const createPolicies = () => policies ??= evaluatePolicies({
				userId: id,
				roles: selectApplicableRoles(facts.roles, facts.assignments, facts.user, now),
				basePolicies: facts.instance.basePolicies,
				uploadLimitBytes: 0,
			});
			return {
				isSuspended: access.isSuspended,
				get isModerator() {
					return access.isModerator;
				},
				get isAdministrator() {
					return access.isAdministrator;
				},
				movedToUri: user.movedToUri,
				// Other channel writes do not evaluate unrelated persisted policies.
				get rateLimitFactor() {
					return createPolicies().rateLimitFactor;
				},
				get canCreateChannel() {
					return access.isAdministrator || createPolicies().canCreateChannel;
				},
			};
		},
		find: (id) => channels.findOneBy({ id }),
		ownsFile: (id, userId) => manager.getRepository(MiDriveFile).existsBy({ id, userId }),
		async insert(value) {
			await channels.insert(value);
			return readFromPrimary(source, (primary) =>
				primary.getRepository(MiChannel).findOneByOrFail({ id: value.id }),
			);
		},
		async update(id, change) {
			await channels.update(id, change);
		},
		async favorite(id, userId, channelId) {
			await favorites.insert({
				id,
				userId,
				channelId,
			});
		},
		async unfavorite(userId, channelId) {
			await favorites.delete({ userId, channelId });
		},
		async load(row: ChannelRow, viewerId, _detailed, _now) {
			const banner = row.bannerId
				? await manager.getRepository(MiDriveFile).findOneByOrFail({ id: row.bannerId })
				: null;
			const bannerUrl = banner
				? publicFileUrl(banner, (await readMeta(manager)).proxyRemoteFiles, media)
				: null;
			return {
				bannerUrl,
				...(viewerId
					? {
						viewer: {
							isFollowing: await manager
								.getRepository(MiChannelFollowing)
								.existsBy({ followerId: viewerId, followeeId: row.id }),
							isFavorited: await favorites.existsBy({ userId: viewerId, channelId: row.id }),
							isMuting: await manager
								.getRepository(MiChannelMuting)
								.existsBy({ userId: viewerId, channelId: row.id }),
						},
					}
					: {}),
			};
		},
	};
}
