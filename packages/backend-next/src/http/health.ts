/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Hono } from 'hono';

export function createHealthHttpApp(check: () => Promise<boolean>, isReady: () => boolean) {
	return new Hono().on('GET', ['/healthz', '/healthz/'], async context => {
		context.header('Cache-Control', 'no-store');
		const checked = Promise.resolve().then(check).catch(() => false);
		const ready = isReady();
		const healthy = ready && await checked;
		return context.body(null, healthy && isReady() ? 200 : 503);
	});
}
