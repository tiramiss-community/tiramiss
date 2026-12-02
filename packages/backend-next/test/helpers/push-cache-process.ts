/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { fork } from 'node:child_process';
import type { RuntimeConfig } from '../../src/config/types.js';
export async function openPushCacheProcess(mode: 'source' | 'next', config: RuntimeConfig) {
	const child = fork(new URL('../fixtures/push-registration/cache-worker.mjs', import.meta.url), [], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
	let id = 0;
	const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
	child.on('message', message => {
		const result = message as { id: number; result?: unknown; error?: string };
		const waiter = pending.get(result.id);
		if (!waiter) {
			return;
		}
		pending.delete(result.id); clearTimeout(waiter.timer);
		if (result.error) {
			waiter.reject(new Error(result.error));
		} else {
			waiter.resolve(result.result);
		}
	});
	const send = (operation: string, extra = {}) => new Promise<unknown>((resolve, reject) => {
		const requestId = ++id;
		const timer = setTimeout(() => {
			pending.delete(requestId); reject(new Error('Push cache process timeout')); child.kill();
		}, 15000);
		pending.set(requestId, { resolve, reject, timer });
		child.send({ id: requestId, operation, ...extra });
	});
	try {
		await send('open', { mode, config });
	} catch(error) {
		child.kill(); throw error;
	}
	return {
		send, async close() {
			try {
				await send('close');
			} finally {
				child.kill();
			}
		}
	};
}
