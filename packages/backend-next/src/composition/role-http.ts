/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createRoleUnassignEndpoints, createPublicRoleEndpoints, createRoleCrudEndpoints, createRoleEndpoints } from '../http/role-api.js';
import { createIdCodec } from '../platform/id-codec.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createRoleCrudApplication } from './role-crud.js';
import { createRoleUnassignApplication } from './role-unassign.js';
import { createRoleApplication } from './role.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createRoleHttpApp(
	resources: Pick<RuntimeResources, 'dataSource' | 'logger' | 'defaultRolePolicies' | 'publishInternalEvent'> & {
		roleMaterials: Pick<RuntimeResources['roleMaterials'], 'changes' | 'invalidateAssignments'>;
	},
	config: Pick<RuntimeConfig, 'id'>,
) {
	const codec = createIdCodec(config.id);
	const application = createRoleApplication({
		dataSource: resources.dataSource,
		ids: { createdAtFromId: codec.createdAtFromId, newAuditId: codec.newId },
		clock: Date.now,
		changes: resources.roleMaterials.changes,
	});
	return createApiEndpoints({
		endpoints: [
			...createRoleEndpoints(application),
			...createRoleUnassignEndpoints(createRoleUnassignApplication({
				dataSource: resources.dataSource, ids: codec,
				invalidateAssignments: resources.roleMaterials.invalidateAssignments,
				publishInternalEvent: (type, body) => resources.publishInternalEvent(type, body),
			})),
			...createRoleCrudEndpoints(createRoleCrudApplication({
				dataSource: resources.dataSource, ids: codec, changes: resources.roleMaterials.changes,
				publishInternalEvent: (type, body) => resources.publishInternalEvent(type, body),
			})),
			{
				name: 'admin/roles/update-default-policies',
				access: { requireCredential: true, requireAdmin: true, kind: 'write:admin:roles' },
				handle: resources.defaultRolePolicies.updateDefaultPolicies,
			},
			...createPublicRoleEndpoints(application),
		],
		authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger),
		logger: resources.logger,
	});
}
