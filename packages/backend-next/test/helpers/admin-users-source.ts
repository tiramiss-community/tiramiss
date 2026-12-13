/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Ajv } from 'ajv';
import {
	MiBlocking, MiFollowing, MiFollowRequest, MiInstance, MiMeta, MiMuting, MiRenoteMuting, MiRole, MiRoleAssignment,
	MiSignin, MiUser, MiUserIp, MiUserMemo, MiUserNotePining, MiUserProfile, MiUserSecurityKey,
} from 'backend-upstream/entities';
import ts from 'typescript';
import { Brackets, In } from 'typeorm';
import { createPinnedUserDetail } from './pinned-user-detail.js';
import manifest from '../fixtures/admin-users/manifest.json' with { type: 'json' };
import accessManifest from '../fixtures/admin-emojis/manifest.json' with { type: 'json' };
import moderationManifest from '../fixtures/moderation-logs/manifest.json' with { type: 'json' };
import type { EntityManager } from 'typeorm';

export type MiAdminUsersEndpoint = 'find-by-email' | 'get-user-ips' | 'show-user' | 'show-users';

function source(directory: string, name: string, sha256: string) {
	const bytes = readFileSync(new URL(`../fixtures/${directory}/${name}.ts.txt`, import.meta.url));
	if (createHash('sha256').update(bytes).digest('hex') !== sha256) {
		throw new Error(`Pinned admin users source drift: ${name}`);
	}
	return bytes.toString();
}

function literal(name: keyof typeof manifest.files) {
	return source('admin-users', name, manifest.files[name].sha256);
}

function compile(code: string, bindings: Record<string, unknown> = {}) {
	const output = ts.transpileModule(`(${code})`, { compilerOptions: { target: ts.ScriptTarget.ES2022, alwaysStrict: false } }).outputText;
	return new Function(...Object.keys(bindings), `return ${output}`)(...Object.values(bindings));
}

class SourceApiError extends Error {
	constructor(readonly body: { kind?: string; httpStatusCode?: number }) {
		super();
	}
}

const sqlLikeEscape = compile(source('moderation-logs', 'sqlLikeEscape', moderationManifest.files.sqlLikeEscape.sha256).replace('export ', ''));
const access = source('admin-emojis', 'access', accessManifest.files.access.sha256);
const authorize = compile(`async function(ep, user, token) { ${access} }`, { ApiError: SourceApiError });
const ajv = new Ajv({ useDefaults: true });
ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);

function compileEndpoint(name: MiAdminUsersEndpoint) {
	const text = literal(name);
	const paramStart = text.indexOf('export const paramDef');
	const handlerStart = text.indexOf('\n\nasync (', paramStart);
	const meta = compile(`{ ${text.slice(0, paramStart).trim().replaceAll('\n\n', ',\n')} }`);
	const param = text.slice(paramStart, handlerStart).replace('export const paramDef = ', '').replace(/;\s*$/, '');
	const run = compile(text.slice(handlerStart).trim().replace(/^async \((.+?)\) =>/, 'async function($1)'), {
		meta, sqlLikeEscape, ApiError: SourceApiError,
	});
	return { meta, validate: ajv.compile(compile(param)), run };
}

export async function createAdminUsersSource(manager: EntityManager, config: { url: string; maxFileSize: number }, createdAtFromId: (id: string) => number) {
	const usersRepository = manager.getRepository(MiUser);
	const userProfilesRepository = manager.getRepository(MiUserProfile);
	const roleAssignmentsRepository = manager.getRepository(MiRoleAssignment);
	const meta = await manager.getRepository(MiMeta).findOneByOrFail({ id: 'singleton' });
	const idService = { parse: (id: string) => ({ date: new Date(createdAtFromId(id)) }) };
	const isLocalUser = (user: MiUser) => user.host === null;
	const roleText = literal('role-service');
	const roleStart = roleText.indexOf('@bindThis');
	const defaultPolicies = compile(roleText.slice(0, roleStart).replace('export const DEFAULT_POLICIES: RolePolicies = ', '').trimEnd().replace(/;$/, ''));
	const roleService = Object.assign(compile(`new class { ${roleText.slice(roleStart).replaceAll('@bindThis', '')} }`, { DEFAULT_POLICIES: defaultPolicies, In }), {
		config, meta, idService, roleAssignmentsRepository, rolesRepository: manager.getRepository(MiRole),
		rolesCache: { fetch: (load: () => unknown) => load() },
		roleAssignmentByUserIdCache: { fetch: (_id: string, load: () => unknown) => load() },
		cacheService: { findUserById: (id: string) => usersRepository.findOneByOrFail({ id }) },
		userEntityService: { isLocalUser, isRemoteUser: (user: MiUser) => !isLocalUser(user) },
	});
	const awaitAll = async (value: Record<string, unknown>) => Object.fromEntries(await Promise.all(
		Object.entries(value).map(async ([key, item]) => [key, await item]),
	));
	const roleEntityService = Object.assign(compile(`new class { ${literal('role-entity').replaceAll('@bindThis', '')} }`, {
		Brackets, DEFAULT_POLICIES: defaultPolicies, awaitAll,
	}), { roleAssignmentsRepository, idService });

	const userEntityService = createPinnedUserDetail({
		config: { url: config.url, host: new URL(config.url).host }, meta, idService, roleService, isLocalUser,
		usersRepository, userProfilesRepository,
		userSecurityKeysRepository: manager.getRepository(MiUserSecurityKey),
		userNotePiningsRepository: manager.getRepository(MiUserNotePining),
		userMemosRepository: manager.getRepository(MiUserMemo),
		followingsRepository: manager.getRepository(MiFollowing),
		followRequestsRepository: manager.getRepository(MiFollowRequest),
		mutingsRepository: manager.getRepository(MiMuting),
		renoteMutingsRepository: manager.getRepository(MiRenoteMuting),
		blockingsRepository: manager.getRepository(MiBlocking),
		noteEntityService: { packMany: (notes: unknown[]) => notes },
		customEmojiService: { populateEmojis: () => ({}) },
		federatedInstanceService: { federatedInstanceCache: { fetch: (host: string) => manager.getRepository(MiInstance).findOneBy({ host }) } },
		announcementService: { getUnreadAnnouncements: async () => [] },
		chatService: { hasUnreadMessages: async () => false },
		getNotificationsInfo: async () => ({ hasUnread: false, unreadCount: 0 }),
		getHasUnreadAntenna: async () => false,
		getHasPendingReceivedFollowRequest: async () => false,
	});
	const dependencies = {
		usersRepository, userProfilesRepository, roleService, roleEntityService, userEntityService, idService,
		userIpsRepository: manager.getRepository(MiUserIp),
		signinsRepository: manager.getRepository(MiSignin),
	};

	return async (name: MiAdminUsersEndpoint, input: object, actorId: string | null, permissions?: string[]) => {
		const { meta: endpointMeta, validate, run } = compileEndpoint(name);
		const actor = actorId === null ? null : await usersRepository.findOneByOrFail({ id: actorId });
		const params = structuredClone(input);
		try {
			await authorize.call({ meta, roleService }, { meta: endpointMeta }, actor, permissions ? { permission: permissions } : null);
			if (!validate(params)) {
				const { schemaPath: param, message: reason } = validate.errors![0];
				return { status: 400, body: { error: {
					message: 'Invalid param.', code: 'INVALID_PARAM', kind: 'client',
					id: '3d81ceae-475f-4600-b2a8-2bc116157532', info: { param, reason },
				} } };
			}
			const result: unknown = await run.call(dependencies, params, actor);
			return { status: 200, body: JSON.parse(JSON.stringify(result)) };
		} catch (error) {
			if (error instanceof SourceApiError) {
				const { httpStatusCode, kind = 'client', ...body } = error.body;
				return { status: httpStatusCode ?? (kind === 'permission' ? 403 : 400), body: { error: { ...body, kind } } };
			}
			const diagnosticMessage = error instanceof Error ? error.message : String(error);
			return { status: 500, diagnosticMessage };
		}
	};
}
