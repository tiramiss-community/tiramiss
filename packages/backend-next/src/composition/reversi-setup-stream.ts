/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createReversiPlayRuntime } from './reversi-play.js';
import { createReversiSetup } from '../modules/reversi/setup.js';
import { renderReversi } from '../modules/reversi/read.js';
import { createReversiStore } from '../platform/database/reversi-read.js';
import { createReversiSetupStore } from '../platform/database/reversi-setup.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';

export function createReversiSetupStream(resources: RuntimeResources, config: RuntimeConfig) {
	const ids = createIdCodec(config.id);
	const pending = new Set<Promise<unknown>>();
	const timers = new Set<ReturnType<typeof setTimeout>>();
	let closing = false;
	const background = (work: Promise<unknown>) => {
		const safe = work.catch(error => {
			try {
				resources.logger.error('reversi.operation-failed', { error });
			} catch {
				// Accepted work must remain drainable when diagnostics fail.
			}
		});
		pending.add(safe);
		void safe.finally(() => pending.delete(safe));
	};
	const reader = createReversiStore(resources.dataSource.manager, resources.redis, {
		url: config.url, createdAtFromId: ids.createdAtFromId, idFromDate: ids.newId,
		cacheFailed: (error, gameId) => resources.logger.error('reversi.cache-write-failed', { error, gameId }),
	});
	const store = createReversiSetupStore(resources.dataSource.manager, resources.redis, { newId: ids.newId, background });
	const operations = createReversiSetup({
		...store, get: reader.ports.get, pack: async (game, now) => renderReversi((await reader.ports.load([game], now))[0], ids.createdAtFromId, true),
		now: Date.now, random: Math.random,
		publish: (id, type, body) => background(resources.postingStream.reversiGame(id, type, body)),
		schedule(callback) {
			if (closing) {
				return;
			}
			const timer = setTimeout(() => {
				timers.delete(timer);
				background(callback());
			}, 3000);
			timers.add(timer);
		},
	});
	const play = createReversiPlayRuntime(resources, config, background);
	return {
		command(gameId: string, userId: string, type: string, body: unknown) {
			if (closing) {
				return;
			}
			if (type === 'ready' && typeof body === 'boolean') {
				background(operations.ready(gameId, userId, body));
			} else if (type === 'updateSettings' && body && typeof body === 'object' && !Array.isArray(body)) {
				const { key, value } = body as Record<string, unknown>;
				background(operations.updateSettings(gameId, userId, key, value));
			} else if (type === 'putStone' && body && typeof body === 'object' && !Array.isArray(body)) {
				const { pos, id } = body as Record<string, unknown>;
				if (typeof pos === 'number' && typeof id === 'string') {
					background(play.operations.putStone(gameId, userId, pos, id));
				}
			} else if (type === 'claimTimeIsUp') {
				background(play.operations.claimTimeIsUp(gameId));
			} else if (type === 'cancel') {
				background(operations.cancel(gameId, userId));
			}
		},
		async close() {
			closing = true;
			for (const timer of timers) {
				clearTimeout(timer);
			}
			timers.clear();
			while (pending.size) {
				await Promise.all([...pending]);
			}
			await Promise.all([reader.idle(), play.idle()]);
		},
	};
}
