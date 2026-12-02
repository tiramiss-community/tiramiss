/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
export function createPushSubscriptionCache<T>(options: {
	redis: { get(key: string): Promise<string | null>; set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown> };
	read(userId: string): Promise<T>;
	now?: () => number;
}) {
	const now = options.now ?? Date.now;
	const memory = new Map<string, { value: T; at: number }>();
	const pending = new Set<Promise<unknown>>();
	let closed = false;
	const key = (userId: string) => `kvcache:userSwSubscriptions:${userId}`;

	function track<V>(task: Promise<V>): Promise<V> {
		pending.add(task);
		void task.then(() => pending.delete(task), () => pending.delete(task));
		return task;
	}

	async function set(userId: string, value: T): Promise<T> {
		memory.set(userId, { value, at: now() });
		await options.redis.set(key(userId), JSON.stringify(value), 'EX', 3600);
		return value;
	}

	function refresh(userId: string): Promise<T> {
		if (closed) {
			return Promise.reject(new Error('Push subscription cache is closed'));
		}
		return track(options.read(userId).then(value => set(userId, value)));
	}

	function fetch(userId: string): Promise<T> {
		if (closed) {
			return Promise.reject(new Error('Push subscription cache is closed'));
		}
		return track((async () => {
			const cached = memory.get(userId);
			if (cached && now() - cached.at <= 180000) {
				return cached.value;
			}
			memory.delete(userId);
			const stored = await options.redis.get(key(userId));
			if (stored !== null) {
				const value = JSON.parse(stored) as T;
				memory.set(userId, { value, at: now() });
				return value;
			}
			return set(userId, await options.read(userId));
		})());
	}

	const timer = setInterval(() => {
		for (const [userId, value] of memory) {
			if (now() - value.at >= 180000) {
				memory.delete(userId);
			}
		}
	}, 180000);
	timer.unref();

	async function close(): Promise<void> {
		closed = true;
		clearInterval(timer);
		await Promise.allSettled([...pending]);
		memory.clear();
	}

	return { fetch, refresh, close };
}
