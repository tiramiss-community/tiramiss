/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Hono } from 'hono';
import { buildUserFeed } from '../modules/user-feeds/public.js';
import type { UserFeedReader } from '../modules/user-feeds/public.js';

export function createUserFeedsApi(options: {
	reader: UserFeedReader; url: string; now(): number;
	readSettings(): Promise<{ ugcVisibilityForVisitor: string; iconUrl: string | null; proxyRemoteFiles: boolean }>;
}) {
	const app = new Hono();
	app.onError((error, c) => c.json({
		statusCode: 500,
		...('code' in error && typeof error.code === 'string' ? { code: error.code } : {}),
		error: 'Internal Server Error', message: error.message,
	}, 500, { 'Content-Type': 'application/json; charset=utf-8' }));
	for (const format of ['atom', 'rss', 'json'] as const) {
		app.get(`/:user{@[^/]+\\.${format}}`, async c => {
			const pathname = new URL(c.req.url).pathname;
			let decoded: string;
			try {
				decoded = decodeURIComponent(pathname);
			} catch {
				return c.json({ error: 'Bad Request', code: 'FST_ERR_BAD_URL', message: `'${pathname}' is not a valid url component`, statusCode: 400 }, 400, { 'Content-Type': 'application/json' });
			}
			const acct = decoded.slice(2, -(format.length + 1));
			if (acct.length > 100) {
				return c.json({ error: 'Bad Request', code: 'FST_ERR_MAX_PARAM_LENGTH', message: `'${decoded}' is exceeding the max param length`, statusCode: 414 }, 414, { 'Content-Type': 'application/json' });
			}
			const [username, host] = acct.replace(/^@/, '').split('@', 2);
			const user = await options.reader.user(username.toLowerCase(), host || null);
			if (user === null) {
				return c.body(null, 404);
			}
			const meta = await options.readSettings();
			if (meta.ugcVisibilityForVisitor === 'none' || (meta.ugcVisibilityForVisitor === 'local' && user.host !== null)) {
				return c.body(null, 404);
			}
			const now = options.now();
			const feed = buildUserFeed(await options.reader.facts(user, meta.proxyRemoteFiles, now), { url: options.url, iconUrl: meta.iconUrl, now }, format);
			return c.body(feed, 200, { 'Content-Type': `${format === 'json' ? 'application/json' : `application/${format}+xml`}; charset=utf-8` });
		});
	}
	return app;
}
