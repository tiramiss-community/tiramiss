/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { systemWebhookEvents } from '../modules/system-webhook/public.js';
import type { InternalEvents } from './internal-events.js';

const changes = new Set<string>(Object.values(systemWebhookEvents));

export function createSystemWebhookCache<T>(options: {
	readActive(): Promise<T[]>;
	events: Pick<InternalEvents, 'register' | 'available'>;
}) {
	let generation = 0;
	let cached: readonly T[] | undefined;
	let closed = false;
	const pending = new Set<Promise<unknown>>();

	function invalidate() {
		generation++;
		cached = undefined;
	}

	const unregister = options.events.register({
		onLost: invalidate,
		onInternal(event) {
			if (changes.has(event.type) && typeof event.body.id === 'string') {
				invalidate();
			}
		},
	});

	async function read(): Promise<readonly T[]> {
		while (!closed) {
			if (cached) {
				return structuredClone(cached);
			}
			const startedAt = generation;
			const rows = await options.readActive();
			if (!closed && startedAt === generation) {
				if (options.events.available()) {
					cached ??= rows;
					return structuredClone(cached);
				}
				return rows;
			}
		}
		throw new Error('System webhook cache is closed');
	}

	return {
		readActive() {
			const task = read();
			pending.add(task);
			void task.then(() => pending.delete(task), () => pending.delete(task));
			return task;
		},
		invalidate,
		async close() {
			closed = true;
			unregister();
			invalidate();
			await Promise.allSettled([...pending]);
		},
	};
}
