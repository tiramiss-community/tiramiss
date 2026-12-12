/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { openInternalEvents } from './internal-events.js';
import type { InternalEvents } from './internal-events.js';
import type { RedisConfig } from '../config/types.js';
import type { UserWebhookEvent, UserWebhookTarget } from './job-queue/user-webhook.js';

type Hook = UserWebhookTarget & { on: string[] };
const activeListTtlMs = 30_000;
const changes = new Set(['webhookCreated', 'webhookUpdated', 'webhookDeleted']);

export async function openUserWebhooks(options: {
	events?: InternalEvents;
	readActive(): Promise<Hook[]>;
	redis: RedisConfig; url: string; timeoutMs: number;
	enqueue(hook: UserWebhookTarget, event: UserWebhookEvent): Promise<void>;
	clock?: () => number;
	registerCleanup?(cleanup: () => Promise<void>): void;
}) {
	const clock = options.clock ?? (() => performance.now());
	let closed = false;
	let cached: { rows: Hook[]; expiresAt: number } | undefined;
	let generation = 0;
	let closeTransport: (() => Promise<void>) | undefined;
	let unregister = () => {};
	let closing: Promise<void> | undefined;

	function invalidate() {
		generation++;
		cached = undefined;
	}

	const close = () => {
		closed = true;
		unregister();
		invalidate();
		closing ??= options.events ? Promise.resolve() : closeTransport?.() ?? Promise.resolve();
		return closing;
	};
	options.registerCleanup?.(close);
	const receiver = options.events ?? await openInternalEvents({ subscriberConfig: options.redis, url: options.url, timeoutMs: options.timeoutMs, onError: () => {}, registerCleanup: close => {
		closeTransport = close;
	} });
	if (!closed) {
		unregister = receiver.register({
			onReady: invalidate,
			onLost: invalidate,
			onInternal(event) {
				if (changes.has(event.type) && typeof event.body.id === 'string') {
					invalidate();
				}
			},
		});
	}

	function fresh(at: number) {
		return receiver.available() && cached && at < cached.expiresAt ? cached.rows : undefined;
	}

	async function enqueue(userId: string, event: UserWebhookEvent): Promise<void> {
		const dispatch = (rows: Hook[]) => Promise.all(rows.filter(hook => hook.userId === userId && hook.on.includes(event.type)).map(hook => options.enqueue(hook, event)));
		while (!closed) {
			const startedAt = clock();
			const hit = fresh(startedAt);
			if (hit) {
				await dispatch(hit);
				return;
			}
			cached = undefined;
			const readGeneration = generation;
			// Measure the TTL from query start so a slow read cannot extend the stale window.
			const expiresAt = startedAt + activeListTtlMs;
			const rows = await options.readActive();
			if (closed || readGeneration !== generation) {
				continue;
			}
			const completedAt = clock();
			const current = fresh(completedAt);
			if (!current && receiver.available() && completedAt < expiresAt) {
				cached = { rows, expiresAt };
			}
			await dispatch(current ?? rows);
			return;
		}
		throw new Error('User webhook cache is closed');
	}

	return { enqueue, close };
}
