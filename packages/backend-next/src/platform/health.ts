/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Meilisearch } from 'meilisearch';
import type { RuntimeConfig } from '../config/types.js';

interface Ping { ping(): Promise<unknown> }

export function createHealthCheck(resources: {
	dataSource: { query(sql: string): Promise<unknown> };
	redis: Ping;
	publisher: Ping;
	subscriber: Ping;
	timelinesRedis: Ping;
	reactionsRedis: Ping;
}, config: Pick<RuntimeConfig, 'fulltextSearch' | 'meilisearch'>) {
	const options = config.fulltextSearch?.provider === 'meilisearch' ? config.meilisearch : undefined;
	const search = options ? new Meilisearch({ host: `${options.ssl ? 'https' : 'http'}://${options.host}:${options.port}`, apiKey: options.apiKey }) : null;
	const pending = new Set<Promise<unknown>>();
	return {
		async check(): Promise<boolean> {
			const checks = [
				() => resources.redis.ping(),
				() => resources.publisher.ping(),
				() => resources.subscriber.ping(),
				() => resources.timelinesRedis.ping(),
				() => resources.reactionsRedis.ping(),
				() => resources.dataSource.query('SELECT 1'),
				...(search ? [() => search.health()] : []),
			];
			const probes = checks.map(check => Promise.resolve().then(check));
			const settled = Promise.allSettled(probes);
			pending.add(settled);
			void settled.then(() => pending.delete(settled));
			return Promise.all(probes).then(() => true, () => false);
		},
		async close(): Promise<void> {
			// A failed probe returns 503 immediately; accepted probes still own resources.
			await Promise.allSettled([...pending]);
		},
	};
}
