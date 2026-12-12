/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiFollowing, MiInstance } from 'backend-upstream/entities';
import { IsNull, MoreThan, Not } from 'typeorm';
import type { EntityManager } from 'typeorm';
import type { InstanceReadPorts, InstanceReadRow } from '../../modules/federation/public.js';

const sortColumns = {
	pubSub: 'followersCount',
	notes: 'notesCount',
	users: 'usersCount',
	following: 'followingCount',
	followers: 'followersCount',
	firstRetrievedAt: 'firstRetrievedAt',
	latestRequestReceivedAt: 'latestRequestReceivedAt',
} as const;

// Keep the public payload independent of columns added to the upstream entity.
const fields = [
	'id', 'firstRetrievedAt', 'host', 'usersCount', 'notesCount', 'followingCount', 'followersCount',
	'isNotResponding', 'suspensionState', 'softwareName', 'softwareVersion', 'openRegistrations', 'name',
	'description', 'maintainerName', 'maintainerEmail', 'iconUrl', 'faviconUrl', 'themeColor', 'infoUpdatedAt',
	'latestRequestReceivedAt', 'moderationNote',
] as const satisfies readonly (keyof InstanceReadRow)[];
const select = Object.fromEntries(fields.map(field => [field, true]));

export function createInstanceReader(manager: EntityManager): Omit<InstanceReadPorts, 'readPolicy' | 'isModerator'> {
	const instances = manager.getRepository(MiInstance);
	const followings = manager.getRepository(MiFollowing);
	return {
		list(input, hosts) {
			const query = instances.createQueryBuilder('instance').select(fields.map(field => `instance.${field}`));
			const key = input.sort?.slice(1) as keyof typeof sortColumns | undefined;
			const order = input.sort?.startsWith('-') ? 'ASC' : 'DESC';
			if (key === undefined) {
				query.orderBy('instance.id', 'DESC');
			} else {
				// The pinned +/−pubSub replaces the first orderBy with the second.
				const nulls = key === 'latestRequestReceivedAt' ? (order === 'ASC' ? 'NULLS FIRST' : 'NULLS LAST') : undefined;
				query.orderBy(`instance.${sortColumns[key]}`, order, nulls);
			}
			for (const filter of ['blocked', 'silenced'] as const) {
				const values = hosts[filter];
				if (values?.length) {
					const operator = input[filter] ? 'IN' : 'NOT IN';
					query.andWhere(`instance.host ${operator} (:...${filter})`, { [filter]: values });
				} else if (input[filter] === true) {
					query.andWhere('1=0');
				}
			}
			if (typeof input.notResponding === 'boolean') {
				query.andWhere('instance.isNotResponding = :notResponding', { notResponding: input.notResponding });
			}
			if (typeof input.suspended === 'boolean') {
				query.andWhere(input.suspended ? "instance.suspensionState != 'none'" : "instance.suspensionState = 'none'");
			}
			if (typeof input.federating === 'boolean') {
				query.andWhere(input.federating
					? '(instance.followingCount > 0 OR instance.followersCount > 0)'
					: '(instance.followingCount = 0 AND instance.followersCount = 0)');
			}
			if (typeof input.subscribing === 'boolean') {
				query.andWhere(input.subscribing ? 'instance.followersCount > 0' : 'instance.followersCount = 0');
			}
			if (typeof input.publishing === 'boolean') {
				query.andWhere(input.publishing ? 'instance.followingCount > 0' : 'instance.followingCount = 0');
			}
			if (input.host) {
				const escaped = input.host.toLowerCase().replace(/([\\%_])/g, '\\$1');
				query.andWhere('instance.host LIKE :host', { host: `%${escaped}%` });
			}
			return query.limit(input.limit).offset(input.offset).getMany();
		},
		find: host => instances.findOne({ select, where: { host } }),
		top: (direction, limit) => instances.find({ select, where: { [direction]: MoreThan(0) }, order: { [direction]: 'DESC' }, take: limit }),
		countRemote: host => followings.countBy({ [host]: Not(IsNull()) }),
		async peers() {
			const rows = await instances.find({ select: { host: true }, where: { suspensionState: 'none' } });
			return rows.map(row => row.host);
		},
	};
}
