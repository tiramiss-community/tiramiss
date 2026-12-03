/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createReversiPlay } from '../modules/reversi/play.js';
import { renderReversi } from '../modules/reversi/read.js';
import { createReversiStore } from '../platform/database/reversi-read.js';
import { createReversiSetupStore } from '../platform/database/reversi-setup.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createReversiPlayRuntime(resources: Pick<RuntimeResources, 'dataSource' | 'redis' | 'logger' | 'postingStream'>, config: RuntimeConfig, background: (work: Promise<unknown>) => void) {
	const ids = createIdCodec(config.id);
	const reader = createReversiStore(resources.dataSource.manager, resources.redis, {
		url: config.url, createdAtFromId: ids.createdAtFromId, idFromDate: ids.newId,
		cacheFailed: (error, gameId) => resources.logger.error('reversi.cache-write-failed', { error, gameId }),
	});
	const store = createReversiSetupStore(resources.dataSource.manager, resources.redis, { newId: ids.newId, background });
	return {
		operations: createReversiPlay({
			...store, get: reader.ports.get, now: Date.now,
			pack: async (game, now) => renderReversi((await reader.ports.load([game], now))[0], ids.createdAtFromId, true),
			publish: (id, type, body) => background(resources.postingStream.reversiGame(id, type, body)),
			turnTimer(id, seconds, color) {
				background(resources.redis.setex(`reversi:game:turnTimer:${id}:${color ? '1' : '0'}`, seconds, ''));
			},
			hasTurnTimer: async (id, color) => (await resources.redis.exists(`reversi:game:turnTimer:${id}:${color ? '1' : '0'}`)) !== 0,
		}),
		idle: reader.idle,
	};
}
