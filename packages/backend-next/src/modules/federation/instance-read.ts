/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput } from '../access/public.js';
import { toPuny } from './host.js';
import { isBlockedHost, isDeliverSuspendedSoftware, isMediaSilencedHost, isSilencedHost } from './policy.js';
import type { AccessRequest } from '../access/public.js';
import type { InstanceSuspensionState } from './instance.js';
import type { FederationPolicy } from './policy.js';

export interface InstanceReadRow {
	id: string;
	firstRetrievedAt: Date;
	host: string;
	usersCount: number;
	notesCount: number;
	followingCount: number;
	followersCount: number;
	isNotResponding: boolean;
	suspensionState: InstanceSuspensionState;
	softwareName: string | null;
	softwareVersion: string | null;
	openRegistrations: boolean | null;
	name: string | null;
	description: string | null;
	maintainerName: string | null;
	maintainerEmail: string | null;
	iconUrl: string | null;
	faviconUrl: string | null;
	themeColor: string | null;
	infoUpdatedAt: Date | null;
	latestRequestReceivedAt: Date | null;
	moderationNote: string;
}

const sorts = [
	'+pubSub', '-pubSub', '+notes', '-notes', '+users', '-users', '+following', '-following',
	'+followers', '-followers', '+firstRetrievedAt', '-firstRetrievedAt', '+latestRequestReceivedAt', '-latestRequestReceivedAt',
] as const;

const filters = ['blocked', 'notResponding', 'suspended', 'silenced', 'federating', 'subscribing', 'publishing'] as const;

export interface InstanceListInput extends Partial<Record<typeof filters[number], boolean | null>> {
	host?: string | null;
	sort?: typeof sorts[number] | null;
	limit: number;
	offset: number;
}

const limit = (defaultValue: number) => ({ type: 'integer', minimum: 1, maximum: 100, default: defaultValue });
const readList = compileInput<InstanceListInput>({
	type: 'object',
	properties: {
		host: { type: 'string', nullable: true },
		...Object.fromEntries(filters.map(filter => [filter, { type: 'boolean', nullable: true }])),
		limit: limit(30),
		offset: { type: 'integer', default: 0 },
		sort: { type: 'string', nullable: true, enum: [...sorts, null] },
	},
});
const readShow = compileInput<{ host: string }>({
	type: 'object', properties: { host: { type: 'string' } }, required: ['host'],
});
const readStats = compileInput<{ limit: number }>({
	type: 'object', properties: { limit: limit(10) },
});

export const instanceListGetTypes = {
	...Object.fromEntries(filters.map(filter => [filter, 'boolean' as const])),
	limit: 'integer', offset: 'integer',
} as const;

export interface InstanceReadPorts {
	list(input: InstanceListInput, hosts: { blocked?: readonly string[]; silenced?: readonly string[] }): Promise<InstanceReadRow[]>;
	find(host: string): Promise<InstanceReadRow | null>;
	top(direction: 'followersCount' | 'followingCount', limit: number): Promise<InstanceReadRow[]>;
	countRemote(host: 'followeeHost' | 'followerHost'): Promise<number>;
	peers(): Promise<string[]>;
	readPolicy(fresh?: boolean): Promise<FederationPolicy>;
	isModerator(actorId: string): Promise<boolean>;
}

function packInstance(row: InstanceReadRow, policy: FederationPolicy, moderator: boolean) {
	const softwareSuspended = isDeliverSuspendedSoftware(policy, row) !== undefined;
	return {
		id: row.id,
		firstRetrievedAt: row.firstRetrievedAt.toISOString(),
		host: row.host,
		usersCount: row.usersCount,
		notesCount: row.notesCount,
		followingCount: row.followingCount,
		followersCount: row.followersCount,
		isNotResponding: row.isNotResponding,
		isSuspended: row.suspensionState !== 'none' || softwareSuspended,
		suspensionState: row.suspensionState === 'none' && softwareSuspended ? 'softwareSuspended' : row.suspensionState,
		isBlocked: isBlockedHost(policy, row.host),
		softwareName: row.softwareName,
		softwareVersion: row.softwareVersion,
		openRegistrations: row.openRegistrations,
		name: row.name,
		description: row.description,
		maintainerName: row.maintainerName,
		maintainerEmail: row.maintainerEmail,
		isSilenced: isSilencedHost(policy, row.host),
		isMediaSilenced: isMediaSilencedHost(policy, row.host),
		iconUrl: row.iconUrl,
		faviconUrl: row.faviconUrl,
		themeColor: row.themeColor,
		infoUpdatedAt: row.infoUpdatedAt?.toISOString() ?? null,
		latestRequestReceivedAt: row.latestRequestReceivedAt?.toISOString() ?? null,
		moderationNote: moderator ? row.moderationNote : null,
	};
}

export function createInstanceRead(ports: InstanceReadPorts) {
	async function pack(rows: readonly InstanceReadRow[], access: AccessRequest) {
		if (rows.length === 0) {
			return [];
		}
		const moderator = access.credential !== null && await ports.isModerator(access.credential.userId);
		const policy = await ports.readPolicy();
		return rows.map(row => packInstance(row, policy, moderator));
	}

	return {
		async list(access: AccessRequest, input: unknown) {
			const query = readList(input);
			const blocked = typeof query.blocked === 'boolean' ? (await ports.readPolicy(true)).blockedHosts : undefined;
			const silenced = typeof query.silenced === 'boolean' ? (await ports.readPolicy(true)).silencedHosts : undefined;
			if (query.silenced === true && silenced?.length === 0) {
				return [];
			}
			return pack(await ports.list(query, { blocked, silenced }), access);
		},
		async show(access: AccessRequest, input: unknown) {
			const row = await ports.find(toPuny(readShow(input).host));
			return row === null ? null : (await pack([row], access))[0];
		},
		async stats(access: AccessRequest, input: unknown) {
			const { limit: count } = readStats(input);
			const [topSub, topPub, remoteSub, remotePub] = await Promise.all([
				ports.top('followersCount', count), ports.top('followingCount', count),
				ports.countRemote('followeeHost'), ports.countRemote('followerHost'),
			]);
			const packed = await pack([...topSub, ...topPub], access);
			return {
				topSubInstances: packed.slice(0, topSub.length),
				otherFollowersCount: Math.max(0, remoteSub - topSub.reduce((sum, row) => sum + row.followersCount, 0)),
				topPubInstances: packed.slice(topSub.length),
				otherFollowingCount: Math.max(0, remotePub - topPub.reduce((sum, row) => sum + row.followingCount, 0)),
			};
		},
		peers: ports.peers,
	};
}
