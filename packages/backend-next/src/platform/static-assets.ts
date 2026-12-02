/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { posix } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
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

function forwardHeaders(source: IncomingHttpHeaders | Headers, stripNominated = false) {
	const entries = source instanceof Headers ? [...source.entries()] : Object.entries(source);
	const connection = source instanceof Headers ? source.get('connection') : source.connection;
	const nominated = new Set(stripNominated ? String(connection ?? '').toLowerCase().split(',').map(value => value.trim()) : []);
	return Object.fromEntries(entries.filter(([name, value]) => value !== undefined && !hopByHop.has(name.toLowerCase()) && !nominated.has(name.toLowerCase()))) as Record<string, string | string[]>;
}

export class ViteHeadersTimeout extends Error {
	constructor() {
		super('Gateway Timeout');
	}
}

function requestVite(request: Request, target: string, upstream: URL, headersTimeoutMs: number): Promise<IncomingMessage> {
	return new Promise((resolve, reject) => {
		const headers = forwardHeaders(request.headers, true);
		headers.host = upstream.host;
		const cleanup = () => clearTimeout(timer);
		const outgoing = (upstream.protocol === 'https:' ? httpsRequest : httpRequest)({ protocol: upstream.protocol, hostname: upstream.hostname.replace(/^\[|\]$/g, ''), port: upstream.port, method: request.method, path: target, headers, signal: request.signal }, incoming => {
			cleanup();
			resolve(incoming);
		});
		const timer = setTimeout(() => outgoing.destroy(new ViteHeadersTimeout()), headersTimeoutMs);
		timer.unref();
		outgoing.once('close', cleanup);
		outgoing.on('error', error => {
			cleanup();
			reject(error);
		});
		if (request.body) {
			Readable.fromWeb(request.body as import('node:stream/web').ReadableStream).on('error', error => outgoing.destroy(error)).pipe(outgoing);
		} else {
			outgoing.end();
		}
	});
}

export async function proxyVite(request: Request, target: string, upstream: URL, headersTimeoutMs = 300000): Promise<Response> {
	const retryable = request.method === 'GET' && !request.headers.get('content-length') && request.body === null;
	for (let attempt = 0; ; attempt++) {
		const incoming = await requestVite(request, target, upstream, headersTimeoutMs);
		if (retryable && incoming.statusCode === 503 && attempt < 10) {
			// Release the old response before another attempt; never replay uploads.
			const retryAfter = incoming.headers['retry-after'];
			for await (const chunk of incoming) {
				void chunk;
			}
			await delay(retryAfter === undefined ? 42 * Math.random() * (attempt + 1) : Number(retryAfter), undefined, { signal: request.signal });
			continue;
		}
		try {
			const body = request.method === 'HEAD' || [204, 205, 304].includes(incoming.statusCode!) || incoming.headers['content-length'] === '0' ? null : Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
			if (body === null) {
				incoming.resume();
			}
			const headers = new Headers();
			// The pinned HTTP/1 source preserves response nomination fields. Only
			// request nomination stripping is shared with its HTTP/2-only helper.
			for (const [name, value] of Object.entries(forwardHeaders(incoming.headers))) {
				for (const entry of Array.isArray(value) ? value : [value]) {
					headers.append(name, entry);
				}
			}
			if (incoming.statusCode === 204) {
				headers.delete('content-length');
			}
			return new Response(body, { status: incoming.statusCode, headers });
		} catch (error) {
			incoming.destroy();
			throw error;
		}
	}
}
