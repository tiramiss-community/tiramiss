/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { RedisQueryResultCache } from 'typeorm/cache/RedisQueryResultCache.js';
import type { DataSource } from 'typeorm';
import type { Redis } from 'ioredis';

/** Keep TypeORM's query/cache semantics and the runtime's socket shutdown contract. */
export class RuntimeQueryCache extends RedisQueryResultCache {
	constructor(source: DataSource) {
		super(source, 'ioredis');
	}

	override async disconnect(): Promise<void> {
		const client = this.client as Redis | undefined;
		this.client = undefined;
		if (!client || client.status === 'end') {
			return;
		}
		// The socket is already closed during backoff. Cancel its retry timer without
		// waiting for a second 'end' event that ioredis does not emit in this state.
		if (client.status === 'reconnecting') {
			client.disconnect();
			return;
		}
		// HTTP/worker work drains before the DataSource. QUIT would add a new response
		// dependency here and reject on a blackhole even after all accepted work finished.
		await new Promise<void>(resolve => {
			client.once('end', resolve);
			client.disconnect();
		});
	}
}
