/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { systemWebhookEvents } from '../modules/system-webhook/public.js';
import type { InternalEvents } from './internal-events.js';

const activeListTtlMs = 30_000;
const changes = new Set<string>(Object.values(systemWebhookEvents));

export function createSystemWebhookCache<T>(options: {
	readActive(): Promise<T[]>;
	events: Pick<InternalEvents, 'register' | 'available'>;
	clock?: () => number;
}) {
	const clock = options.clock ?? (() => performance.now());
	let generation = 0;
	let cached: { rows: T[]; expiresAt: number } | undefined;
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

	function fresh(at: number): T[] | undefined {
		return cached && at < cached.expiresAt ? cached.rows : undefined;
	}

	async function read(): Promise<readonly T[]> {
		while (!closed) {
			const startedAt = clock();
			const hit = fresh(startedAt);
			if (hit) {
				return structuredClone(hit);
			}
			cached = undefined;
			const startedGeneration = generation;
			const expiresAt = startedAt + activeListTtlMs;
			const rows = await options.readActive();
			if (!closed && startedGeneration === generation) {
				const completedAt = clock();
				if (!options.events.available() || completedAt >= expiresAt) {
					return rows;
				}
				const current = fresh(completedAt);
				if (current) {
					return structuredClone(current);
				}
				cached = { rows, expiresAt };
				return structuredClone(rows);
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
