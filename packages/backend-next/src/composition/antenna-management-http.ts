/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiUser } from 'backend-upstream/entities';
import { AntennaError, createAntennaManagement } from '../modules/antenna/public.js';
import { evaluatePolicies, selectApplicableRoles } from '../modules/role/public.js';
import { createAntennaManagementStore } from '../platform/database/antenna-management.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createIdCodec } from '../platform/id-codec.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createAntennaManagementHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger' | 'publishInternalEvent'>, config: Pick<RuntimeConfig, 'id'>) {
	const { manager } = resources.dataSource;
	const ids = createIdCodec(config.id);
	const pending = new Set<Promise<void>>();
	const application = createAntennaManagement({
		...createAntennaManagementStore(manager), ...ids, now: Date.now,
		async readActor(id) {
			const user = await manager.getRepository(MiUser).findOneByOrFail({ id });
			return { isSuspended: user.isSuspended, isModerator: false, isAdministrator: false, movedToUri: user.movedToUri };
		},
		async readLimit(userId) {
			const facts = await readRoleAuthorizationFacts(manager, userId, ids.createdAtFromId);
			return evaluatePolicies({ userId, roles: selectApplicableRoles(facts.roles, facts.assignments, facts.user, Date.now()), basePolicies: facts.instance.basePolicies, uploadLimitBytes: Infinity }).antennaLimit;
		},
		publish(type, row) {
			const work = Promise.resolve().then(() => resources.publishInternalEvent(type, row)).catch(error => {
				try {
					resources.logger.error('antenna.publish-failed', { error });
				} catch { /* Diagnostics cannot change a committed operation. */ }
			});
			pending.add(work);
			void work.then(() => pending.delete(work));
		},
	});
	return {
		app: createApiEndpoints({
			authenticate: createTokenAuthenticator(manager, resources.logger), logger: resources.logger,
			endpoints: (['create', 'update', 'delete', 'show', 'list'] as const).map(operation => ({
				name: `antennas/${operation}`,
				access: { requireCredential: true, kind: `${operation === 'show' || operation === 'list' ? 'read' : 'write'}:account` },
				handle: (access, input) => application.execute(operation, access, input),
				errors: error => error instanceof AntennaError ? { code: error.code, id: error.id, message: error.message, kind: error.code === 'YOUR_ACCOUNT_MOVED' ? 'permission' : 'client' } : undefined,
			})),
		}),
		async idle() {
			while (pending.size) {
				await Promise.all([...pending]);
			}
		},
	};
}
