/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import type { InternalEvents } from './internal-events.js';

export function createChannelRelationCache(options: {
	name: string;
	refreshEvent: string;
	deleteEvent: string;
	redis: {
		get(key: string): Promise<string | null>;
		set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
		del(key: string): Promise<unknown>;
	};
	events: Pick<InternalEvents, 'register'>;
	read(userId: string): Promise<Set<string>>;
	onError(error: unknown): void;
	now?: () => number;
}) {
	const now = options.now ?? Date.now;
	const memory = new Map<
		string,
		{
			at: number;
			value: Set<string>;
		}
	>();
	const pending = new Set<Promise<unknown>>();
	let closed = false;
	const report = (error: unknown) => {
		try {
			options.onError(error);
		} catch {
			/* Diagnostics cannot reject detached cache work. */
		}
	};
	const key = (id: string) => `kvcache:${options.name}:${id}`;

	function track<T>(work: Promise<T>): Promise<T> {
		pending.add(work);
		void work.then(
			() => pending.delete(work),
			() => pending.delete(work),
		);
		return work;
	}

	function checkOpen() {
		if (closed) {
			throw new Error('Channel relation cache is closed');
		}
	}

	async function set(id: string, value: Set<string>) {
		memory.set(id, { at: now(), value });
		await options.redis.set(key(id), JSON.stringify([...value]), 'EX', 1800);
		return value;
	}

	function get(id: string): Promise<Set<string> | undefined> {
		return track(
			(async () => {
				checkOpen();
				const cached = memory.get(id);
				if (cached && now() - cached.at <= 60000) {
					return cached.value;
				}
				memory.delete(id);
				const stored = await options.redis.get(key(id));
				if (stored === null) {
					return undefined;
				}
				const value = new Set<string>(JSON.parse(stored));
				memory.set(id, { at: now(), value });
				return value;
			})(),
		);
	}

	function refresh(id: string) {
		return track(
			(async () => {
				checkOpen();
				return set(id, await options.read(id));
			})(),
		);
	}

	function remove(id: string) {
		return track(
			(async () => {
				checkOpen();
				memory.delete(id);
				await options.redis.del(key(id));
			})(),
		);
	}

	const unregister = options.events.register({
		onInternal(event) {
			if (typeof event.body.userId !== 'string') {
				return;
			}
			if (event.type === options.refreshEvent) {
				void refresh(event.body.userId).catch(report);
			} else if (event.type === options.deleteEvent) {
				void remove(event.body.userId).catch(report);
			}
		},
	});
	const timer = setInterval(() => {
		for (const [id, cached] of memory) {
			if (now() - cached.at >= 60000) {
				memory.delete(id);
			}
		}
	}, 180000);
	timer.unref();
	let closing: Promise<void> | undefined;
	return {
		get,
		refresh,
		delete: remove,
		fetch(id: string): Promise<Set<string>> {
			return track((async () => (await get(id)) ?? set(id, await options.read(id)))());
		},
		close(): Promise<void> {
			if (!closing) {
				closed = true;
				unregister();
				clearInterval(timer);
				closing = Promise.allSettled([...pending]).then(() => {
					memory.clear();
				});
			}
			return closing;
		},
	};
}
