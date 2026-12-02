/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { posix } from 'node:path';
import { Readable } from 'node:stream';
import send from '@fastify/send';

export interface StaticAssetRoots {
	staticAssets: string;
	clientAssets: string;
	assets: string;
	frontendViteOut: string;
	frontendEmbedViteOut: string;
	swAssets: string;
	tarball: string;
}

interface StaticAssetResponse {
	status: number;
	headers: Record<string, string>;
	body?: Readable;
	error?: { message: string; headers?: Record<string, string> };
}

export function createStaticAssetReader(roots: StaticAssetRoots) {
	return async (root: keyof StaticAssetRoots, pathname: string, request: { method: string; headers: Record<string, string> }, cache: { maxAge: number; immutable?: boolean }): Promise<StaticAssetResponse> => {
		// The static plugin rejects non-canonical paths before send normalizes them.
		if (pathname.includes('\\') || pathname.includes('\0') || posix.normalize(pathname) !== pathname || /(?:^|\/)\.\.(?:\/|$)/.test(pathname)) {
			return { status: 403, headers: {}, error: { message: 'Forbidden' } };
		}
		const options = { root: roots[root], dotfiles: 'allow' as const, ...cache };
		let result = await send(Object.assign(Readable.from([]), request), encodeURI(pathname), options);
		if (result.type === 'directory' && !pathname.endsWith('/')) {
			result.stream.destroy();
			result = await send(Object.assign(Readable.from([]), request), encodeURI(pathname + '/'), options);
		}
		if (result.type !== 'file') {
			result.stream.destroy();
			if (result.type === 'directory' || result.statusCode === 404) {
				return { status: 404, headers: {} };
			}
			return { status: result.statusCode, headers: {}, error: result.metadata.error };
		}
		if (result.statusCode !== 304 && !Object.keys(result.headers).some(name => name.toLowerCase() === 'content-type')) {
			result.headers['content-type'] = 'application/octet-stream';
		}
		if (request.method === 'HEAD' || result.statusCode === 304) {
			result.stream.destroy();
			return { status: result.statusCode, headers: result.headers };
		}
		return { status: result.statusCode, headers: result.headers, body: result.stream };
	};
}

const hopByHop = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

function forwardHeaders(source: IncomingHttpHeaders | Headers) {
	const entries = source instanceof Headers ? [...source.entries()] : Object.entries(source);
	return Object.fromEntries(entries.filter(([name, value]) => value !== undefined && !hopByHop.has(name.toLowerCase()))) as Record<string, string | string[]>;
}

export function proxyVite(request: Request, target: string, upstream: URL): Promise<Response> {
	return new Promise((resolve, reject) => {
		const headers = forwardHeaders(request.headers);
		headers.host = upstream.host;
		const outgoing = (upstream.protocol === 'https:' ? httpsRequest : httpRequest)({ protocol: upstream.protocol, hostname: upstream.hostname.replace(/^\[|\]$/g, ''), port: upstream.port, method: request.method, path: target, headers, signal: request.signal }, incoming => {
			try {
				const body = request.method === 'HEAD' || [204, 205, 304].includes(incoming.statusCode!) ? null : Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
				if (body === null) {
					incoming.resume();
				}
				const headers = new Headers();
				for (const [name, value] of Object.entries(forwardHeaders(incoming.headers))) {
					for (const entry of Array.isArray(value) ? value : [value]) {
						headers.append(name, entry);
					}
				}
				if (incoming.statusCode === 204) {
					headers.delete('content-length');
				}
				resolve(new Response(body, { status: incoming.statusCode, headers }));
			} catch (error) {
				incoming.destroy();
				reject(error);
			}
		});
		outgoing.on('error', reject);
		if (request.body) {
			Readable.fromWeb(request.body as import('node:stream/web').ReadableStream).on('error', error => outgoing.destroy(error)).pipe(outgoing);
		} else {
			outgoing.end();
		}
	});
}
