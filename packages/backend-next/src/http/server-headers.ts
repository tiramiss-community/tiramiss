/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import type { Context, MiddlewareHandler } from 'hono';
import type { RedirectStatusCode } from 'hono/utils/http-status';
import type { RuntimeConfig } from '../config/types.js';

// Standalone AP adapters and the ordinary app share this filter. Check a response once.
const evaluatedRedirects = new WeakSet<Response>();

async function filterRedirect(
	context: Context, location: string, selfUrl: string, production: boolean,
	allowExternalApRedirect: () => Promise<boolean>, unchanged: () => Response,
): Promise<Response> {
	const effectiveLocation = production ? location : location.replace(/^http:\/\//, 'https://');
	if (!/application\/activity\+json|application\/ld\+json.+activitystreams/i.test(context.req.header('accept') ?? '')
		|| effectiveLocation.startsWith(`https://${new URL(selfUrl).host}/`)
		|| await allowExternalApRedirect()) {
		const response = unchanged();
		evaluatedRedirects.add(response);
		return response;
	}
	context.header('Location', undefined);
	context.header('Content-Length', undefined);
	context.header('Content-Type', 'text/plain; charset=utf-8');
	context.header('Link', `<${encodeURI(location)}>; rel="canonical"`);
	return context.body([
		'Refusing to relay remote ActivityPub object lookup.', '',
		`Please remove 'application/activity+json' and 'application/ld+json' from the Accept header or fetch using the authoritative URL at ${location}.`,
	].join('\n'), 406);
}

export function activityPubRedirect(
	context: Context, location: string, status: RedirectStatusCode,
	parts: { selfUrl: string; production: boolean; allowExternalApRedirect(): Promise<boolean> },
): Promise<Response> {
	return filterRedirect(context, location, parts.selfUrl, parts.production, parts.allowExternalApRedirect, () => context.redirect(location, status));
}

export function serverHeaders(
	config: Pick<RuntimeConfig, 'url' | 'disableHsts'>,
	allowExternalApRedirect: () => Promise<boolean>,
): MiddlewareHandler {
	return async (context, next) => {
		if (config.url.startsWith('https') && !config.disableHsts) {
			context.header('Strict-Transport-Security', 'max-age=15552000; preload');
		}
		await next();
		const location = context.res.headers.get('location');
		if (context.res.status < 300 || context.res.status >= 400 || location === null || evaluatedRedirects.has(context.res)) {
			return;
		}
		context.res = await filterRedirect(context, location, config.url, process.env.NODE_ENV === 'production', allowExternalApRedirect, () => context.res);
	};
}
