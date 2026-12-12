/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createApiEndpoints } from '../http/api-endpoint.js';
import { createSystemWebhookManagement, NoSuchSystemWebhook } from '../modules/system-webhook/public.js';
import { roleAccessFacts } from '../modules/role/public.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { appendModerationLog } from '../platform/database/moderation-log.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { createSystemWebhookStore } from '../platform/database/system-webhooks.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createSystemWebhookAdminHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger' | 'publishInternalEvent' | 'systemWebhooks'>, config: Pick<RuntimeConfig, 'id'>) {
	const { manager } = resources.dataSource;
	const ids = createIdCodec(config.id);
	const pending = new Set<Promise<void>>();

	function start(effect: string, work: () => Promise<unknown>) {
		const task = Promise.resolve().then(work).then(() => {}, () => {
			try {
				resources.logger.error('system-webhook.effect-failed', { effect });
			} catch { /* Diagnostics cannot affect committed settings. */ }
		});
		pending.add(task);
		void task.then(() => pending.delete(task));
	}

	const application = createSystemWebhookManagement({
		...createSystemWebhookStore(resources.dataSource),
		newId: ids.newId,
		clock: Date.now,
		async readActor(userId, atMs) {
			return roleAccessFacts(userId, await readRoleAuthorizationFacts(manager, userId, ids.createdAtFromId), atMs);
		},
		publish(type, row) {
			resources.systemWebhooks.invalidate();
			start(type, () => resources.publishInternalEvent(type, row));
		},
		audit: entry => start(entry.type, () => appendModerationLog(manager, entry, ids.newId)),
	});

	const app = createApiEndpoints({
		authenticate: createTokenAuthenticator(manager, resources.logger),
		logger: resources.logger,
		endpoints: (['create', 'delete', 'list', 'show', 'update'] as const).map(operation => ({
			name: `admin/system-webhook/${operation}`,
			access: { requireCredential: true, requireModerator: true, secure: true, kind: 'write:admin:system-webhook' },
			handle: (access, input) => application[operation](access, input, Date.now()),
			errors: error => error instanceof NoSuchSystemWebhook ? {
				message: 'No such SystemWebhook.', code: 'NO_SUCH_SYSTEM_WEBHOOK',
				id: '38dd1ffe-04b4-6ff5-d8ba-4e6a6ae22c9d', kind: 'server', status: 404,
			} : undefined,
		})),
	});
	return { app, async idle() {
		await Promise.all([...pending]);
	} };
}
