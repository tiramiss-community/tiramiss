/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Context } from 'hono';
import { renderClientErrorPage, renderFlushPage, renderBrowserToolPage } from '../modules/web/public.js';
import { upstreamRelease } from '../config/upstream-release.js';

function parserError(context: Context, status: 400 | 413 | 415, code: string, message: string) {
	const error = status === 400 ? 'Bad Request' : status === 413 ? 'Payload Too Large' : 'Unsupported Media Type';
	return context.body(JSON.stringify({ statusCode: status, code, error, message }), status, { 'Content-Type': 'application/json; charset=utf-8' });
}

function clearBrowserCache(context: Context) {
	if (!['GET', 'POST'].includes(context.req.method)) {
		return context.body(null, 405);
	}
	context.header('Clear-Site-Data', '"cache", "prefetchCache", "prerenderCache", "executionContexts"');
	return context.body(null, 204);
}

export function createBrowserControlApi(options: {
	url: string;
	reportError(error: Error, id: string): void;
}) {
	const host = new URL(options.url).host;
	const app = new Hono();
	app.onError((error, context) => {
		const id = randomUUID();
		options.reportError(error, id);
		const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
		return context.body(renderClientErrorPage(code, id), 500, {
			'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'max-age=10, must-revalidate',
		});
	});
	app.all('/api/clear-browser-cache', async (context, next) => {
		if (!['GET', 'HEAD', 'TRACE', 'DELETE', 'OPTIONS', 'PATCH', 'PUT', 'POST', 'QUERY'].includes(context.req.method)) {
			const target = new URL(context.req.url);
			return context.body(JSON.stringify({ message: `Route ${context.req.method}:${target.pathname}${target.search} not found`, error: 'Not Found', statusCode: 404 }), 404, { 'Content-Type': 'application/json; charset=utf-8' });
		}
		context.header('Access-Control-Allow-Origin', '*');
		if (context.req.method === 'OPTIONS') {
			if (!context.req.header('origin') || !context.req.header('access-control-request-method')) {
				return context.body('Invalid Preflight Request', 400, { 'Content-Type': 'text/plain' });
			}
			context.header('Vary', 'Access-Control-Request-Headers');
			context.header('Access-Control-Allow-Methods', 'GET,HEAD,POST');
			const headers = context.req.header('access-control-request-headers');
			if (headers) {
				context.header('Access-Control-Allow-Headers', headers);
			}
			return context.body(null, 204);
		}
		context.header('Cache-Control', 'private, max-age=0, must-revalidate');
		if (['POST', 'PUT', 'PATCH', 'DELETE', 'QUERY'].includes(context.req.method)) {
			const type = context.req.header('content-type')?.split(';', 1)[0].trim().toLowerCase();
			if (context.req.method === 'QUERY') {
				if (type === undefined) {
					return parserError(context, 400, 'FST_ERR_ROUTE_MISSING_CONTENT_TYPE', "Method 'QUERY' must provide a 'Content-Type' header.");
				}
				if (!context.req.header('transfer-encoding') && (!context.req.header('content-length') || context.req.header('content-length') === '0')) {
					return parserError(context, 400, 'FST_ERR_ROUTE_MISSING_CONTENT', "Method 'QUERY' must provide a request body.");
				}
			}
			if (type === undefined && (context.req.header('transfer-encoding') || Number(context.req.header('content-length') ?? 0) > 0)) {
				return parserError(context, 415, 'FST_ERR_CTP_INVALID_MEDIA_TYPE', 'Unsupported Media Type');
			}
			if (type === 'multipart/form-data') {
				// The source multipart plugin marks the request without consuming its body.
				return clearBrowserCache(context);
			}
			if (type !== undefined && type !== 'application/json' && type !== 'text/plain') {
				return parserError(context, 415, 'FST_ERR_CTP_INVALID_MEDIA_TYPE', 'Unsupported Media Type');
			}
		}
		await next();
	}, bodyLimit({
		maxSize: 1048576,
		onError: context => parserError(context, 413, 'FST_ERR_CTP_BODY_TOO_LARGE', 'Request body is too large'),
	}), async context => {
		if (['POST', 'PUT', 'PATCH', 'DELETE', 'QUERY'].includes(context.req.method)) {
			const type = context.req.header('content-type')?.split(';', 1)[0].trim().toLowerCase();
			const body = await context.req.text();
			if (type !== 'application/json' && type !== 'text/plain' && (type !== undefined || body.length > 0)) {
				return parserError(context, 415, 'FST_ERR_CTP_INVALID_MEDIA_TYPE', 'Unsupported Media Type');
			}
			if (type === 'application/json') {
				if (body.length === 0) {
					return parserError(context, 400, 'FST_ERR_CTP_EMPTY_JSON_BODY', "Body cannot be empty when content-type is set to 'application/json'");
				}
				try {
					JSON.parse(body.charCodeAt(0) === 0xFEFF ? body.slice(1) : body, (key, value: unknown) => {
						if (key === '__proto__' || (key === 'constructor' && value !== null && typeof value === 'object' && Object.hasOwn(value, 'prototype'))) {
							throw new Error('Invalid JSON property');
						}
						return value;
					});
				} catch {
					return parserError(context, 400, 'FST_ERR_CTP_INVALID_JSON_BODY', "Body is not valid JSON but content-type is set to 'application/json'");
				}
			}
		}
		return clearBrowserCache(context);
	});
	for (const path of ['/flush', '/streaming', '/bios', '/cli']) {
		app.use(path, async (context, next) => {
			context.header('X-Frame-Options', 'DENY');
			await next();
		});
	}
	for (const page of ['bios', 'cli'] as const) {
		app.get(`/${page}`, context => context.body(renderBrowserToolPage(page, upstreamRelease.version), 200, { 'Content-Type': 'text/html; charset=utf-8' }));
	}
	app.get('/flush', context => {
		const origin = context.req.header('origin');
		const originUrl = origin ? new URL(origin) : null;
		if (originUrl === null || (originUrl.protocol === 'https:' && originUrl.host === host)) {
			context.header('Clear-Site-Data', '"*"');
		}
		context.header('Set-Cookie', 'http-flush-failed=1; Path=/flush; Max-Age=60');
		return context.body(renderFlushPage(), 200, { 'Content-Type': 'text/html; charset=utf-8' });
	});
	app.get('/streaming', context => context.body(null, 503, { 'Cache-Control': 'private, max-age=0' }));
	return app;
}
