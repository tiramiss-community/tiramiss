/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
export function createUserMuteCache(options: {
	redis: {
		get(key: string): Promise<string | null>;
		set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
		del(key: string): Promise<unknown>;
	};
	namespace: 'userMutings' | 'renoteMutings';
	read(id: string): Promise<Set<string>>;
	now?: () => number;
}) {
	const now = options.now ?? Date.now;
	const memory = new Map<string, { at: number; value: Set<string> }>();
	const pending = new Set<Promise<unknown>>();
	let closed = false;
	const key = (id: string) => `kvcache:${options.namespace}:${id}`;

	function track<T>(work: () => Promise<T>): Promise<T> {
		if (closed) {
			return Promise.reject(new Error('User mute cache is closed'));
		}
		const task = work();
		pending.add(task);
		void task.then(
			() => pending.delete(task),
			() => pending.delete(task),
		);
		return task;
	}

	async function set(id: string, value: Set<string>) {
		memory.set(id, { at: now(), value });
		await options.redis.set(key(id), JSON.stringify([...value]), 'EX', 1800);
		return value;
	}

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
		fetch(id: string): Promise<Set<string>> {
			return track(async () => {
				const cached = memory.get(id);
				if (cached && now() - cached.at <= 60000) {
					return cached.value;
				}
				memory.delete(id);
				const stored = await options.redis.get(key(id));
				if (stored !== null) {
					const value = new Set<string>(JSON.parse(stored));
					memory.set(id, { at: now(), value });
					return value;
				}
				return set(id, await options.read(id));
			});
		},
		refresh(id: string): Promise<void> {
			return track(async () => {
				await set(id, await options.read(id));
			});
		},
		delete(id: string): Promise<void> {
			return track(async () => {
				memory.delete(id);
				await options.redis.del(key(id));
			});
		},
		close(): Promise<void> {
			if (!closing) {
				closed = true;
				clearInterval(timer);
				closing = Promise.allSettled([...pending]).then(() => {
					memory.clear();
				});
			}
			return closing;
		},
	};
}
