/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import type { Context, MiddlewareHandler } from 'hono';
import type { RedirectStatusCode } from 'hono/utils/http-status';
import type { RuntimeConfig } from '../config/types.js';

// Hono may clone a finalized Response while adding headers. Reuse the same request decision.
const evaluatedRedirects = new WeakMap<Context, { status: number; location: string | null }>();

async function filterRedirect(
	context: Context, location: string, selfUrl: string, production: boolean,
	allowExternalApRedirect: () => Promise<boolean>, unchanged: () => Response,
): Promise<Response> {
	const effectiveLocation = production ? location : location.replace(/^http:\/\//, 'https://');
	if (!/application\/activity\+json|application\/ld\+json.+activitystreams/i.test(context.req.header('accept') ?? '')
		|| effectiveLocation.startsWith(`https://${new URL(selfUrl).host}/`)
		|| await allowExternalApRedirect()) {
		const response = unchanged();
		evaluatedRedirects.set(context, { status: response.status, location: response.headers.get('location') });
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
	return filterRedirect(context, location, parts.selfUrl, parts.production, () => parts.allowExternalApRedirect(), () => context.redirect(location, status));
}

function discardResponse(response: Response): void {
	try {
		// A remote stream cancellation promise must not delay the HTTP response.
		void response.body?.cancel().catch(() => {});
	} catch {
		// Cleanup failure must not replace the policy denial or the original lookup error.
	}
}

export function serverHeaders(
	config: Pick<RuntimeConfig, 'url' | 'disableHsts'>,
	allowExternalApRedirect: () => Promise<boolean>,
): MiddlewareHandler {
	return async (context, next) => {
		try {
			await next();
			const location = context.res.headers.get('location');
			const previous = evaluatedRedirects.get(context);
			if (context.res.status >= 300 && context.res.status < 400 && location !== null
				&& !(previous?.status === context.res.status && previous.location === location)) {
				const original = context.res;
				const filtered = await filterRedirect(context, location, config.url, process.env.NODE_ENV === 'production', allowExternalApRedirect, () => original);
				context.res = filtered;
				if (filtered !== original) {
					discardResponse(original);
				}
			}
		} catch (error) {
			const original = context.res;
			// Hono merges existing response headers into onError results. A failed policy
			// lookup must not turn the error into a redirect or retain an empty body length.
			for (const name of ['Location', 'Content-Length', 'Content-Type', 'Content-Encoding', 'Transfer-Encoding']) {
				context.header(name, undefined);
			}
			context.res = context.body(null, 500);
			discardResponse(original);
			throw error;
		} finally {
			if (config.url.startsWith('https') && !config.disableHsts) {
				context.header('Strict-Transport-Security', 'max-age=15552000; preload');
			}
		}
	};
}
