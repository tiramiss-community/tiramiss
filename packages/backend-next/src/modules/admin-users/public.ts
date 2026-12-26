/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { compileInput, requireCredential } from '../access/public.js';
import { evaluatePolicies, evaluatePrivileges, roleAccessFacts, selectApplicableRoles } from '../role/public.js';
import type { AccessRequest } from '../access/public.js';
import type { RoleAuthorizationFacts, RoleDefinition, RoleShowData } from '../role/public.js';
import type { MiDetailedUserReader } from '../user-detail/public.js';

export class EmailUserNotFound extends Error {}

export interface MiAdminUserListInput {
	limit: number;
	offset: number;
	sort?: '+follower' | '-follower' | '+createdAt' | '-createdAt' | '+updatedAt' | '-updatedAt' | '+lastActiveDate' | '-lastActiveDate';
	state: 'all' | 'alive' | 'available' | 'admin' | 'moderator' | 'adminOrModerator' | 'suspended';
	origin: 'combined' | 'local' | 'remote';
	username: string | null;
	hostname: string | null;
}

const readEmail = compileInput<{ email: string }>({
	type: 'object',
	properties: { email: { type: 'string' } },
	required: ['email'],
});
const readUser = compileInput<{ userId: string }>({
	type: 'object',
	properties: { userId: { type: 'string', format: 'misskey:id' } },
	required: ['userId'],
});
const readList = compileInput<MiAdminUserListInput>({
	type: 'object',
	properties: {
		limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
		offset: { type: 'integer', default: 0 },
		sort: { type: 'string', enum: ['+follower', '-follower', '+createdAt', '-createdAt', '+updatedAt', '-updatedAt', '+lastActiveDate', '-lastActiveDate'] },
		state: { type: 'string', enum: ['all', 'alive', 'available', 'admin', 'moderator', 'adminOrModerator', 'suspended'], default: 'all' },
		origin: { type: 'string', enum: ['combined', 'local', 'remote'], default: 'combined' },
		username: { type: 'string', nullable: true, default: null },
		hostname: { type: 'string', nullable: true, default: null },
	},
	required: [],
});

interface AdminUserDetails {
	followedMessage: string | null;
	email: string | null;
	emailVerified: boolean;
	autoAcceptFollowed: boolean;
	noCrawle: boolean;
	preventAiLearning: boolean;
	alwaysMarkNsfw: boolean;
	autoSensitive: boolean;
	carefulBot: boolean;
	injectFeaturedNote: boolean;
	receiveAnnouncementEmail: boolean;
	mutedWords: (string[] | string)[];
	mutedInstances: string[];
	notificationRecieveConfig: Record<string, unknown>;
	isSuspended: boolean;
	isHibernated: boolean;
	lastActiveDate: Date | null;
	moderationNote: string | null;
}

interface AdminUsersPorts {
	users: MiDetailedUserReader;
	readRoleFacts(userId: string): Promise<RoleAuthorizationFacts & { roles: readonly RoleDefinition[] }>;
	findByEmail(email: string): Promise<string | null>;
	readDetails(userId: string): Promise<AdminUserDetails | null>;
	listIds(input: MiAdminUserListInput, now: number): Promise<string[]>;
	readIps(userId: string): Promise<{ ip: string; createdAt: Date }[]>;
	readSignins(userId: string): Promise<{ id: string; userId: string; ip: string; headers: Record<string, unknown>; success: boolean }[]>;
	readRoleDisplay(roles: readonly RoleDefinition[], now: number): Promise<RoleShowData[]>;
	createdAtFromId(id: string): number;
	uploadLimitBytes: number;
}

export function createAdminUsers(ports: AdminUsersPorts) {
	async function authorize(access: AccessRequest, now: number) {
		const actor = requireCredential(access.credential);
		const facts = roleAccessFacts(actor.userId, await ports.readRoleFacts(actor.userId), now);
		access.authorizeFacts(facts);
		return { actor, facts };
	}

	return {
		async findByEmail(access: AccessRequest, raw: unknown, now: number) {
			await authorize(access, now);
			const { email } = readEmail(raw);
			const id = await ports.findByEmail(email);
			if (id === null) {
				throw new EmailUserNotFound();
			}
			return ports.users.readOne(id, null, now);
		},
		async getIps(access: AccessRequest, raw: unknown, now: number) {
			await authorize(access, now);
			const { userId } = readUser(raw);
			const rows = await ports.readIps(userId);
			return rows.map(row => ({ ip: row.ip, createdAt: row.createdAt.toISOString() }));
		},
		async showUser(access: AccessRequest, raw: unknown, now: number) {
			const { facts: actorFacts } = await authorize(access, now);
			const { userId } = readUser(raw);
			const details = await ports.readDetails(userId);
			if (details === null) {
				throw new Error('user not found');
			}

			const facts = await ports.readRoleFacts(userId);
			const roles = selectApplicableRoles(facts.roles, facts.assignments, facts.user, now);
			const privileges = evaluatePrivileges(userId, facts.instance.rootUserId, roles);
			const policies = evaluatePolicies({ userId, roles, basePolicies: facts.instance.basePolicies, uploadLimitBytes: ports.uploadLimitBytes });
			if (!actorFacts.isAdministrator && privileges.isAdministrator) {
				throw new Error('cannot show info of admin');
			}

			const [signins, roleDisplay] = await Promise.all([
				ports.readSignins(userId),
				ports.readRoleDisplay(roles, now),
			]);
			return {
				...details,
				lastActiveDate: details.lastActiveDate?.toISOString() ?? null,
				moderationNote: details.moderationNote ?? '',
				isModerator: privileges.isModerator,
				isSilenced: !policies.canPublicNote,
				signins,
				policies,
				roles: roleDisplay,
				roleAssigns: facts.assignments
					.filter(row => row.expiresAtMs === null || row.expiresAtMs > now)
					.map(row => ({
						createdAt: new Date(ports.createdAtFromId(row.id)).toISOString(),
						expiresAt: row.expiresAtMs === null ? null : new Date(row.expiresAtMs).toISOString(),
						roleId: row.roleId,
					})),
			};
		},
		async showUsers(access: AccessRequest, raw: unknown, now: number) {
			const { actor } = await authorize(access, now);
			const ids = await ports.listIds(readList(raw), now);
			return ports.users.readMany(ids, actor.userId, now);
		},
	};
}
