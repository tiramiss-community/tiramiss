/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { performance } from 'node:perf_hooks';
import { routePath } from 'hono/route';
import type { IncomingMessage, OutgoingHttpHeader, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import type { Handler, MiddlewareHandler } from 'hono';
import type { LoggingConfig } from '../config/logging.js';
import type { Logger } from '../application/logger.js';

export interface HttpAccessLog {
	middleware: MiddlewareHandler;
	fallback: Handler;
	observe(request: IncomingMessage, response: ServerResponse): void;
}

function headerValue(headers: OutgoingHttpHeaders | OutgoingHttpHeader[] | undefined, header: string) {
	if (Array.isArray(headers)) {
		const index = headers.findIndex((name, i) => i % 2 === 0 && typeof name === 'string' && name.toLowerCase() === header);
		return index < 0 ? undefined : headers[index + 1];
	}
	const key = headers && Object.keys(headers).find(name => name.toLowerCase() === header);
	return key ? headers?.[key] : undefined;
}

function responseSize(value: unknown): number | null {
	const first = Array.isArray(value) ? value[0] : value;
	const size = typeof first === 'number' ? first : (typeof first === 'string' && /^\d+$/.test(first) ? Number(first) : NaN);
	return Number.isSafeInteger(size) && size >= 0 ? size : null;
}

function implicitContentLength(response: ServerResponse, headers: OutgoingHttpHeaders | OutgoingHttpHeader[] | undefined) {
	// @hono/node-server sets Node's framing length directly on its fast path.
	const framing = response as ServerResponse & {
		_contentLength?: number | null;
		_hasBody?: boolean;
		_removedContLen?: boolean;
		useChunkedEncodingByDefault?: boolean;
		chunkedEncoding?: boolean;
	};
	if (framing._hasBody && framing.useChunkedEncodingByDefault && !framing._removedContLen && !framing.chunkedEncoding
		&& !response.hasHeader('transfer-encoding') && headerValue(headers, 'transfer-encoding') === undefined) {
		return framing._contentLength;
	}
	return undefined;
}

function errorType(error: Error): string {
	try {
		const name = error.name;
		return typeof name === 'string' && /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(name) ? name : 'Error';
	} catch {
		return 'Error';
	}
}

export function createHttpAccessLog(logging: LoggingConfig | undefined, logger: Logger, nodeEnv = process.env.NODE_ENV): HttpAccessLog | undefined {
	const access = logging?.access;
	if (access?.bodies.request || access?.bodies.response) {
		logger.warn?.(nodeEnv === 'production'
			? 'logging.access.bodies is disabled in production mode'
			: 'logging.access.bodies is unavailable in backend-next');
	}
	if (!access?.statusClasses.length || !logger.writeAccess) {
		return undefined;
	}

	const metadata = new WeakMap<ServerResponse, { route: string | null; errorType?: string; unmatched?: boolean }>();
	return {
		async middleware(c, next) {
			try {
				await next();
			} finally {
				const outgoing: ServerResponse | undefined = c.env?.outgoing;
				const state = outgoing && metadata.get(outgoing);
				if (state) {
					const route = routePath(c);
					state.route = !state.unmatched && route && route !== '*' && route !== '/*' ? route : null;
					if (c.error) {
						state.errorType = errorType(c.error);
					}
				}
			}
		},
		fallback(c) {
			const outgoing: ServerResponse | undefined = c.env?.outgoing;
			const state = outgoing && metadata.get(outgoing);
			if (state) {
				state.unmatched = true;
			}
			return c.notFound();
		},
		observe(request, response) {
			const start = performance.now();
			const method = request.method ?? '';
			const state: { route: string | null; errorType?: string } = { route: null };
			metadata.set(response, state);
			let size: number | null = null;
			const writeHead = response.writeHead.bind(response);
			// Node can send writeHead's headers directly without making them visible to getHeader().
			response.writeHead = function (...args: [statusCode: number, reasonOrHeaders?: string | OutgoingHttpHeaders | OutgoingHttpHeader[], headers?: OutgoingHttpHeaders | OutgoingHttpHeader[]]) {
				const result = Reflect.apply(writeHead, this, args) as ServerResponse;
				const [, reasonOrHeaders, headers] = args;
				const writtenHeaders = typeof reasonOrHeaders === 'string' || reasonOrHeaders === undefined ? headers : reasonOrHeaders;
				size = responseSize(response.getHeader('content-length') ?? headerValue(writtenHeaders, 'content-length') ?? implicitContentLength(response, writtenHeaders));
				return result;
			};
			response.once('finish', () => {
				try {
					logger.writeAccess?.({
						method,
						route: state.route,
						...(state.errorType !== undefined ? { errorType: state.errorType } : {}),
						statusCode: response.statusCode,
						durationMs: performance.now() - start,
						responseSizeBytes: size,
					});
				} catch {
					// A failed sink must not skip later finish listeners, including shutdown's idle cleanup.
				}
			});
		},
	};
}
