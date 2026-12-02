/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import IPCIDR from 'ip-cidr';
import { createFlashListsHttp } from './flash-lists-http.js';
import { createFlash, FlashError } from '../modules/flash/public.js';
import { createFlashStore } from '../platform/database/flash.js';
import { createApiRateLimiter } from '../platform/api-rate-limit.js';
import { appendModerationLog } from '../platform/database/moderation-log.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
export function createFlashHttp(resources: Pick<RuntimeResources, 'dataSource' | 'redis' | 'logger'>, config: RuntimeConfig) {
	const lists = createFlashListsHttp(resources, config);
	const ids = createIdCodec(config.id);
	const { manager } = resources.dataSource;
	const consume = createApiRateLimiter(resources.redis);
	const pending = new Set<Promise<void>>();

	async function limit(operation: 'create' | 'update', userId: string, factor: number) {
		const exceeded = await consume({ key: `flash/${operation}`, duration: 3600000, max: operation === 'create' ? 10 : 300 }, userId, factor);
		if (exceeded) {
			throw new FlashError('RATE_LIMIT_EXCEEDED', 'd5826d14-3982-4d2e-8011-b9e9f02499ef', 'Rate limit exceeded. Please try again later.', exceeded);
		}
	}

	const application = createFlash({
		...createFlashStore(resources.dataSource, { url: config.url, ...config.noteMedia, createdAtFromId: ids.createdAtFromId }),
		newId: () => ids.newId(Date.now()), now: Date.now,
		limit,

		audit(entry) {
			// The upstream log promise is not awaited after deletion.
			const task = Promise.resolve().then(() => appendModerationLog(manager, entry, ids.newId)).then(() => {}, error => {
				try {
					resources.logger.error('flash.audit-failed', { error });
				} catch { /* Saved state does not depend on diagnostics. */ }
			});
			pending.add(task);
			void task.then(() => pending.delete(task));
		},
	});
	const app = createApiEndpoints({
		authenticate: createTokenAuthenticator(manager, resources.logger),
		logger: resources.logger,
		endpoints: (['create', 'update', 'delete', 'show'] as const).map(operation => ({
			name: `flash/${operation}`,
			limitGuest: operation === 'create' || operation === 'update' ? async ip => {
				if (ip !== undefined && config.enableIpRateLimit !== false) {
					await limit(operation, ipRateActor(ip), 1);
				}
			} : undefined,
			access: { requireCredential: operation !== 'show', ...(operation !== 'show' ? { kind: 'write:flash' } : {}) },
			handle: (access, input) => application[operation](access, input, Date.now()),
			errors: error => error instanceof FlashError ? { code: error.code, id: error.id, message: error.message, ...(error.info ? { info: error.info } : {}), ...(error.code === 'YOUR_ACCOUNT_MOVED' ? { kind: 'permission' as const } : {}), ...(error.code === 'RATE_LIMIT_EXCEEDED' ? { status: 429 } : {}) } : undefined,
		})),
	});
	app.route('/', lists.app);
	return { app, async idle() {
		await lists.idle();
		while (pending.size) {
			await Promise.all([...pending]);
		}
	} };
}

export function ipRateActor(ip: string): string {
	try {
		return 'ip-' + BigInt('0b' + IPCIDR.createAddress(ip).mask(64)).toString(36);
	} catch {
		return 'ip-' + BigInt('0b' + IPCIDR.createAddress(ip.replace(/:[0-9]+$/, '')).mask(64)).toString(36);
	}
}
