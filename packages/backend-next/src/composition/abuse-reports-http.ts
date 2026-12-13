/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { randomUUID } from 'node:crypto';
import { createUserDetailReader } from './user-detail.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { AbuseReportNotFound, createAbuseReportAdministration } from '../modules/abuse-reports/public.js';
import { roleAccessFacts } from '../modules/role/public.js';
import { createAbuseReportStore } from '../platform/database/abuse-reports.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { appendModerationLog } from '../platform/database/moderation-log.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeConfig } from '../config/types.js';
import type { RuntimeResources } from './create-runtime.js';

export function createAbuseReportsHttp(resources: RuntimeResources, config: RuntimeConfig) {
	const { manager } = resources.dataSource;
	const ids = createIdCodec(config.id);
	const users = createUserDetailReader(resources, config);
	const administration = createAbuseReportAdministration({
		...createAbuseReportStore(manager),
		users,
		readSystemActor: () => resources.federationKeys.ensureSystemAccount('actor'),
		enqueueDelivery: input => resources.enqueueAbuseReportDelivery(input),
		deliveryFailed: (error, reportId) => resources.logger.error('abuse-report.delivery-enqueue-failed', { error, reportId }),
		selfUrl: config.url,
		newActivityId: randomUUID,
		createdAtFromId: ids.createdAtFromId,
		idFromDate: ids.newId,
		authorizationFacts: async (id, now) => roleAccessFacts(id, await readRoleAuthorizationFacts(manager, id, ids.createdAtFromId), now),
		appendAudit: entry => appendModerationLog(manager, { ...entry, occurredAtMs: Date.now() }, ids.newId),
		auditFailed: (error, reportId) => resources.logger.error('abuse-report.audit-failed', { error, reportId }),
	});
	const app = createApiEndpoints({
		authenticate: createTokenAuthenticator(manager, resources.logger),
		logger: resources.logger,
		endpoints: [{
			name: 'admin/abuse-user-reports',
			access: { requireCredential: true, requireModerator: true, kind: 'read:admin:abuse-user-reports' },
			handle: (access, input) => administration.list(access, input, Date.now()),
		}, {
			name: 'admin/update-abuse-user-report',
			access: { requireCredential: true, requireModerator: true, kind: 'write:admin:resolve-abuse-user-report' },
			handle: (access, input) => administration.updateNote(access, input, Date.now()),
			errors: error => error instanceof AbuseReportNotFound ? {
				message: 'No such abuse report.',
				code: 'NO_SUCH_ABUSE_REPORT',
				id: '15f51cf5-46d1-4b1d-a618-b35bcbed0662',
				kind: 'server',
				status: 404,
			} : undefined,
		}, {
			name: 'admin/forward-abuse-user-report',
			access: { requireCredential: true, requireModerator: true, kind: 'write:admin:resolve-abuse-user-report' },
			handle: (access, input) => administration.forward(access, input, Date.now()),
			errors: error => error instanceof AbuseReportNotFound ? {
				message: 'No such abuse report.',
				code: 'NO_SUCH_ABUSE_REPORT',
				id: '8763e21b-d9bc-40be-acf6-54c1a6986493',
				kind: 'server',
				status: 404,
			} : undefined,
		}],
	});
	return {
		app,
		async idle() {
			await Promise.all([users.idle(), administration.idle()]);
		},
	};
}
