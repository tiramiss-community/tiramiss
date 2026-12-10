/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createRequestEvaluation, RoleNotFound, RoleMemberNotFound, RoleMemberEditingDenied, type RoleEvaluation, type RoleShowData } from '../modules/role/public.js';
import { roleResponse } from './role-response.js';
import type { AccessRequest } from '../modules/access/public.js';
import type { ApiEndpoint } from './api-endpoint.js';
import type { ApiErrorBody } from './api-error.js';

function noSuchRole(id: string) {
	return (error: unknown): ApiErrorBody | undefined => error instanceof RoleNotFound ? { message: 'No such role.', code: 'NO_SUCH_ROLE', id } : undefined;
}

async function withEvaluation<T>(work: (evaluation: RoleEvaluation) => Promise<T>): Promise<T> {
	const evaluation = createRequestEvaluation(Date.now);
	try {
		return await work(evaluation);
	} finally {
		evaluation.close();
	}
}

export function createRoleEndpoints(dependencies: {
	showRole(access: AccessRequest, input: unknown, evaluation: RoleEvaluation): Promise<RoleShowData>;
	updateRole(access: AccessRequest, input: unknown, evaluation: RoleEvaluation): Promise<void>;
}): ApiEndpoint[] {
	return [
		{
			name: 'admin/roles/show',
			access: { requireCredential: true, requireModerator: true, kind: 'read:admin:roles' },
			handle: (access, input) => withEvaluation(async evaluation => roleResponse(await dependencies.showRole(access, input, evaluation))),
			errors: noSuchRole('07dc7d34-c0d8-49b7-96c6-db3ce64ee0b3'),
		},
		{
			name: 'admin/roles/update',
			access: { requireCredential: true, requireAdmin: true, kind: 'write:admin:roles' },
			handle: (access, input) => withEvaluation(evaluation => dependencies.updateRole(access, input, evaluation)),
			errors: noSuchRole('cd23ef55-09ad-428a-ac61-95a45e124b32'),
		},
	];
}

export function createPublicRoleEndpoints(dependencies: {
	showPublicRole(access: AccessRequest, input: unknown, evaluation: RoleEvaluation): Promise<RoleShowData>;
	listPublicRoles(access: AccessRequest, input: unknown, evaluation: RoleEvaluation): Promise<RoleShowData[]>;
}): ApiEndpoint[] {
	return [
		{
			name: 'roles/list',
			access: { requireCredential: true, kind: 'read:account' },
			handle: (access, input) => withEvaluation(async evaluation => (await dependencies.listPublicRoles(access, input, evaluation)).map(roleResponse)),
		},
		{
			name: 'roles/show',
			access: {},
			handle: (access, input) => withEvaluation(async evaluation => roleResponse(await dependencies.showPublicRole(access, input, evaluation))),
			errors: noSuchRole('de5502bf-009a-4639-86c1-fec349e46dcb'),
		},
	];
}

export function createRoleCrudEndpoints(dependencies: {
	createRole(access: AccessRequest, input: unknown, evaluation: RoleEvaluation): Promise<RoleShowData>;
	deleteRole(access: AccessRequest, input: unknown, evaluation: RoleEvaluation): Promise<void>;
	listAdminRoles(access: AccessRequest, input: unknown, evaluation: RoleEvaluation): Promise<RoleShowData[]>;
}): ApiEndpoint[] {
	return [
		{
			name: 'admin/roles/create',
			access: { requireCredential: true, requireAdmin: true, kind: 'write:admin:roles' },
			handle: (access, input) => withEvaluation(async evaluation => roleResponse(await dependencies.createRole(access, input, evaluation))),
		},
		{
			name: 'admin/roles/delete',
			access: { requireCredential: true, requireAdmin: true, kind: 'write:admin:roles' },
			handle: (access, input) => withEvaluation(evaluation => dependencies.deleteRole(access, input, evaluation)),
			errors: noSuchRole('de0d6ecd-8e0a-4253-88ff-74bc89ae3d45'),
		},
		{
			name: 'admin/roles/list',
			access: { requireCredential: true, requireModerator: true, kind: 'read:admin:roles' },
			handle: (access, input) => withEvaluation(async evaluation => (await dependencies.listAdminRoles(access, input, evaluation)).map(roleResponse)),
		},
	];
}

export function createRoleUnassignEndpoints(dependencies: {
	unassignRole(access: AccessRequest, input: unknown, evaluation: RoleEvaluation): Promise<void>;
}): ApiEndpoint[] {
	return [{
		name: 'admin/roles/unassign',
		access: { requireCredential: true, requireModerator: true, kind: 'write:admin:roles' },
		handle: (access, input) => withEvaluation(evaluation => dependencies.unassignRole(access, input, evaluation)),
		errors: error => {
			if (error instanceof RoleNotFound) {
				return { message: 'No such role.', code: 'NO_SUCH_ROLE', id: '6e519036-a70d-4c76-b679-bc8fb18194e2' };
			}
			if (error instanceof RoleMemberNotFound) {
				return { message: 'No such user.', code: 'NO_SUCH_USER', id: '2b730f78-1179-461b-88ad-d24c9af1a5ce' };
			}
			if (error instanceof RoleMemberEditingDenied) {
				return { message: 'Only administrators can edit members of the role.', code: 'ACCESS_DENIED', id: '24636eee-e8c1-493e-94b2-e16ad401e262' };
			}
			return undefined;
		},
	}];
}
