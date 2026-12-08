/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import type { Hono } from 'hono';
const work = new WeakMap<Hono, Array<() => Promise<void>>>();
export function registerHttpAppWork(app: Hono, idle: () => Promise<void>): void {
	const callbacks = work.get(app) ?? [];
	callbacks.push(idle);
	work.set(app, callbacks);
}
/** Call after accepted HTTP handlers finish, so none can add later work. */
export async function drainHttpAppWork(app: Hono): Promise<void> {
	await Promise.all((work.get(app) ?? []).map(idle => idle()));
}
