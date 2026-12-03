/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createRegistry } from '../modules/registry/public.js';
import { createRegistryEndpoints } from '../http/registry-api.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createRegistryStore } from '../platform/database/registry.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createRegistryHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger' | 'postingStream'>, config: RuntimeConfig) {
	const ids = createIdCodec(config.id);
	const pending = new Set<Promise<void>>();
	const application = createRegistry({
		...createRegistryStore(resources.dataSource.manager), newId: () => ids.newId(Date.now()), now: () => new Date(),
		publish(userId, update) {
			const task = resources.postingStream.main(userId, 'registryUpdated', update).catch(error => {
				try {
					resources.logger.error('registry.publish-failed', { error });
				} catch {
					// Diagnostics cannot turn a committed update into a failed request or drain.
				}
			});
			pending.add(task);
			void task.then(() => pending.delete(task));
		},
	});
	return {
		app: createApiEndpoints({ authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger), endpoints: createRegistryEndpoints(application), logger: resources.logger }),
		async idle() {
			while (pending.size) {
				await Promise.all([...pending]);
			}
		},
	};
}
