/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createBubbleGame, InvalidBubbleGameSeed } from '../modules/bubble-game/public.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createBubbleGameStore } from '../platform/database/bubble-game.js';
import { createApiRateLimiter } from '../platform/api-rate-limit.js';
import { createIdCodec } from '../platform/id-codec.js';
import { ipRateActor } from './flash-http.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
class BubbleGameRateExceeded extends Error {
	constructor(readonly info: object) {
		super('Rate limit exceeded. Please try again later.');
	}
}
export function createBubbleGameHttp(resources: Pick<RuntimeResources, 'dataSource' | 'redis' | 'logger'>, config: RuntimeConfig) {
	const ids = createIdCodec(config.id);
	const consume = createApiRateLimiter(resources.redis);

	async function limit(actorId: string, factor: number) {
		const info = await consume({ key: 'bubble-game/register', duration: 3600000, max: 120, minInterval: 30000 }, actorId, factor);
		if (info) {
			throw new BubbleGameRateExceeded(info);
		}
	}

	const application = createBubbleGame({ ...createBubbleGameStore(resources.dataSource.manager, { url: config.url, createdAtFromId: ids.createdAtFromId }), newId: ids.newId, limit });
	return createApiEndpoints({
		authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger), logger: resources.logger,
		endpoints: [{
			name: 'bubble-game/register', access: { requireCredential: true, kind: 'write:account' },
			limitGuest: async ip => {
				if (ip !== undefined && config.enableIpRateLimit !== false) {
					await limit(ipRateActor(ip), 1);
				}
			},
			handle: (access, input) => application.register(access, input, () => Date.now()),
			errors: error => error instanceof InvalidBubbleGameSeed ? { message: error.message, code: error.code, id: error.id }
				: error instanceof BubbleGameRateExceeded ? { message: error.message, code: 'RATE_LIMIT_EXCEEDED', id: 'd5826d14-3982-4d2e-8011-b9e9f02499ef', status: 429, info: error.info } : undefined,
		}, {
			name: 'bubble-game/ranking', access: {}, allowGet: true, cacheSec: 60,
			handle: (_access, input) => application.ranking(input, Date.now()),
		}],
	});
}
