/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createReversiSetupStream } from './reversi-setup-stream.js';
import { createIdCodec } from '../platform/id-codec.js';
import { createStreamingReader } from '../platform/database/streaming.js';
import { openStreamingServer } from '../platform/streaming-server.js';
import type { Server } from 'node:http';
import type { RuntimeConfig } from '../config/types.js';
import type { RuntimeResources } from './create-runtime.js';
import type { ServerStatsReader } from '../modules/server-stats/public.js';
import type { QueueStatsReader } from '../modules/queue/public.js';

export async function openPostingWebSocket(server: Server, resources: RuntimeResources, config: RuntimeConfig, onFailure: (error: Error) => void, queueStats?: QueueStatsReader, serverStats?: ServerStatsReader) {
	const reversi = createReversiSetupStream(resources, config);
	const streaming = await openStreamingServer(server, {
		redis: { ...config.redisForPubsub, connectTimeout: config.processes.startupTimeoutMs }, selfUrl: config.url,
		ports: { ...createStreamingReader(resources.dataSource.manager, resources.reactionsRedis, resources.logger, { ...config.noteMedia, url: config.url, createdAtFromId: createIdCodec(config.id).createdAtFromId }, resources.actorEmojis, resources.channelMuting.cache, resources.userMuting), reversiGame: reversi },
		logger: resources.logger, onFailure, queueStats, serverStats,
	});
	return { async close() {
		await Promise.all([streaming.close(), reversi.close()]);
	} };
}
