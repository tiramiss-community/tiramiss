/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { STATUS_CODES } from 'node:http';
import { Readable } from 'node:stream';
import { Hono } from 'hono';
import { ViteHeadersTimeout } from '../platform/static-assets.js';
import { getAvatarImagesPath } from './avatar-images-api.js';
import type { createStaticAssetReader } from '../platform/static-assets.js';

function requestTarget(request: Request, bindings?: unknown) {
	const incoming = bindings && typeof bindings === 'object' && 'incoming' in bindings ? bindings.incoming : undefined;
	if (incoming && typeof incoming === 'object' && 'url' in incoming && typeof incoming.url === 'string') {
		return incoming.url;
	}
	return request.url.slice(request.url.indexOf('/', request.url.indexOf(':') + 3));
}

const prefixes = ['vite', 'embed_vite', 'assets', 'client-assets', 'static-assets', 'tarball'];
// Preserve the original path so WHATWG URL normalization cannot erase rejected
// dot segments before static dispatch. Existing routes keep their path rules.
export const getStaticAssetsPath: Hono['getPath'] = (request, options) => {
	const path = requestTarget(request, options?.env).split('?', 1)[0];
	if (prefixes.some(prefix => path === `/${prefix}` || path.startsWith(`/${prefix}/`))) {
		return path;
	}
	const boundary = path.indexOf('/', 1);
	try {
		const prefix = decodeURIComponent(boundary === -1 ? path : path.slice(0, boundary));
		if (prefix === '/vite' || prefix === '/embed_vite') {
			return prefix + (boundary === -1 ? '' : path.slice(boundary));
		}
	} catch { /* Other routes keep their existing decoding behavior. */ }
	return getAvatarImagesPath(request, options);
};

function json(body: object, status: number, headers: Record<string, string> = {}) {
	const text = JSON.stringify(body);
	return new Response(text, { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(Buffer.byteLength(text)), ...headers } });
}

function notFound(method: string, target: string) {
	return json({ message: `Route ${method}:${target} not found`, error: 'Not Found', statusCode: 404 }, 404);
}

function viteDestination(target: string, prefix: string): string | null {
	const query = target.indexOf('?');
	const pathname = query === -1 ? target : target.slice(0, query);
	const reference = pathname.replaceAll('\t', '').replaceAll('\n', '').replaceAll('\r', '').replaceAll('\0', '').trimStart().replaceAll('\\', '/');
	if (/^[a-z][a-z\d+.-]*:/i.test(reference) || reference.startsWith('//')) {
		return null;
	}
	const decoded = decodeURIComponent(reference).replaceAll('\\', '/');
	if (decoded.split('/').includes('..')) {
		return null;
	}
	const base = 'http://vite.invalid';
	const resolved = new URL(pathname, base);
	if (resolved.origin !== base || (resolved.pathname !== `/${prefix}` && !resolved.pathname.startsWith(`/${prefix}/`))) {
		return null;
	}
	return resolved.pathname + (query === -1 ? '' : target.slice(query));
}

export function createStaticAssetsApi(options: {
	built: boolean;
	file: ReturnType<typeof createStaticAssetReader>;
	proxy(request: Request, target: string, embed: boolean): Promise<Response>;
}) {
	const app = new Hono({ getPath: getStaticAssetsPath });
	for (const [prefix, root, maxAge, immutable] of [
		['vite', 'frontendViteOut', 2592000000, true],
		['embed_vite', 'frontendEmbedViteOut', 2592000000, true],
		['assets', 'assets', 604800000, false],
		['client-assets', 'clientAssets', 604800000, false],
		['static-assets', 'staticAssets', 604800000, false],
		['tarball', 'tarball', 2592000000, true],
	] as const) {
		app.all(`/${prefix}/*`, async c => {
			const target = requestTarget(c.req.raw, c.env);
			const pathname = target.split('?', 1)[0];
			// find-my-way validates percent encodings before route hooks run.
			try {
				decodeURIComponent(pathname);
			} catch {
				return json({ error: 'Bad Request', code: 'FST_ERR_BAD_URL', message: `'${target}' is not a valid url component`, statusCode: 400 }, 400, { 'Content-Type': 'application/json' });
			}
			const developmentProxy = !options.built && (prefix === 'vite' || prefix === 'embed_vite');
			const boundary = pathname.indexOf('/', 1);
			const rawPrefix = boundary === -1 ? pathname : pathname.slice(0, boundary);
			const encodedProxyPrefix = developmentProxy && decodeURIComponent(rawPrefix) === `/${prefix}`;
			if (!pathname.startsWith(`/${prefix}/`) && pathname !== `/${prefix}` && !encodedProxyPrefix) {
				return notFound(c.req.method, target);
			}
			if (developmentProxy) {
				const rewritten = `/${prefix}${boundary === -1 ? '' : pathname.slice(boundary)}${target.slice(pathname.length)}`;
				const destination = viteDestination(rewritten, prefix);
				if (destination === null) {
					return json({ statusCode: 400, error: 'Bad Request', message: 'source/request contain invalid characters' }, 400);
				}
				try {
					return await options.proxy(c.req.raw, destination, prefix === 'embed_vite');
				} catch (error) {
					if (error instanceof ViteHeadersTimeout) {
						return json({ statusCode: 504, code: 'FST_REPLY_FROM_GATEWAY_TIMEOUT', error: 'Gateway Timeout', message: 'Gateway Timeout' }, 504);
					}
					return json({ statusCode: 500, code: 'FST_REPLY_FROM_INTERNAL_SERVER_ERROR', error: 'Internal Server Error', message: error instanceof Error ? error.message : 'Internal Server Error' }, 500);
				}
			}
			if (!['GET', 'HEAD'].includes(c.req.method) || pathname === `/${prefix}`) {
				return notFound(c.req.method, target);
			}
			if (immutable && target.includes('?')) {
				return new Response(null, { status: 301, headers: { Location: target.slice(0, target.indexOf('?')), ...(c.req.method === 'HEAD' ? {} : { 'Content-Length': '0' }) } });
			}
			return fileResponse(root, decodeURI(pathname.slice(prefix.length + 1)), { maxAge, immutable }, c.req.raw, target);
		});
	}
	for (const [path, root, maxAge] of [
		['/favicon.ico', 'staticAssets', 0], ['/apple-touch-icon.png', 'staticAssets', 0], ['/sw.js', 'swAssets', 600000], ['/embed.js', 'staticAssets', 86400000],
	] as const) {
		app.get(path, c => fileResponse(root, path, { maxAge }, c.req.raw, requestTarget(c.req.raw, c.env)));
	}

	async function fileResponse(root: Parameters<typeof options.file>[0], path: string, cache: Parameters<typeof options.file>[3], request: Request, target: string) {
		const result = await options.file(root, path, { method: request.method, headers: Object.fromEntries(request.headers) }, cache);
		if (result.status === 404) {
			return notFound(request.method, target);
		}
		if (result.error) {
			return json({ statusCode: result.status, error: STATUS_CODES[result.status], message: result.error.message }, result.status, result.error.headers);
		}
		return new Response(result.body ? Readable.toWeb(result.body) as ReadableStream<Uint8Array> : null, { status: result.status, headers: result.headers });
	}

	return app;
}
