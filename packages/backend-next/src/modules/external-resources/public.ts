/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createHash } from 'node:crypto';
import Parser from 'rss-parser';
import { compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { OutboundHttp } from '../../application/outbound-http.js';

export type ExternalResourceOperation = 'fetch-rss' | 'fetch-external-resources';
export class ExternalResourceError extends Error {
	constructor(public readonly code: 'INVALID_URL' | 'FETCH_RSS_FAILED' | 'FETCH_RSS_UNAVAILABLE' | 'EXT_RESOURCE_RETURNED_INVALID_SCHEMA' | 'EXT_RESOURCE_HASH_DIDNT_MATCH') {
		super(code);
	}
}
export interface ExternalResourcePorts extends Pick<OutboundHttp, 'send' | 'getJson'> {
	readActor(userId: string): Promise<{ access: AccessFacts; rateLimitFactor: number }>;
	limit(operation: ExternalResourceOperation, userId: string, factor: number): Promise<void>;
}
const readRssInput = compileInput<{ url: string }>({ type: 'object', properties: { url: { type: 'string' } }, required: ['url'] });
const readResourceInput = compileInput<{ url: string; hash: string }>({ type: 'object', properties: { url: { type: 'string' }, hash: { type: 'string' } }, required: ['url', 'hash'] });

function normalizeRssUrl(input: string): string {
	if (input.length === 0 || input.length > 8192) {
		throw new ExternalResourceError('INVALID_URL');
	}
	let url: URL;
	try {
		url = new URL(input);
	} catch {
		throw new ExternalResourceError('INVALID_URL');
	}
	if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username !== '' || url.password !== '') {
		throw new ExternalResourceError('INVALID_URL');
	}
	url.hash = '';
	return url.href;
}

export function createExternalResources(ports: ExternalResourcePorts) {
	const inFlight = new Map<string, Promise<Parser.Output<Parser.Item>>>();

	async function fetchRss(url: string) {
		const response = await ports.send(url, { method: 'GET', headers: { Accept: 'application/rss+xml, */*' }, timeoutMs: 5000, maxBytes: 1024 * 1024 });
		const finalUrl = new URL(response.finalUrl);
		if (finalUrl.protocol !== 'http:' && finalUrl.protocol !== 'https:') {
			throw new Error('Invalid final URL protocol');
		}
		const text = await response.text();
		return await new Parser({ xml2js: { async: true } }).parseString(text);
	}

	return {
		async fetchResource(access: AccessRequest, input: unknown) {
			const credential = requireCredential(access.credential);
			const actor = await ports.readActor(credential.userId);
			await ports.limit('fetch-external-resources', credential.userId, actor.rateLimitFactor);
			access.authorizeFacts(actor.access);
			const { url, hash } = readResourceInput(input);
			const result = await ports.getJson(url) as { type: string; data: string };
			if (!result.data || !result.type) {
				throw new ExternalResourceError('EXT_RESOURCE_RETURNED_INVALID_SCHEMA');
			}
			const digest = createHash('sha512').update(result.data.replace(/\r\n/g, '\n')).digest('hex');
			if (digest !== hash) {
				throw new ExternalResourceError('EXT_RESOURCE_HASH_DIDNT_MATCH');
			}
			return { type: result.type, data: result.data };
		},
		async fetchRss(access: AccessRequest, input: unknown) {
			if (access.credential) {
				const actor = await ports.readActor(access.credential.userId);
				await ports.limit('fetch-rss', access.credential.userId, actor.rateLimitFactor);
			}
			const url = normalizeRssUrl(readRssInput(input).url);
			const existing = inFlight.get(url);
			if (existing) {
				return await existing;
			}
			if (inFlight.size >= 32) {
				throw new ExternalResourceError('FETCH_RSS_UNAVAILABLE');
			}
			const request = fetchRss(url).catch(() => {
				throw new ExternalResourceError('FETCH_RSS_FAILED');
			}).finally(() => {
				inFlight.delete(url);
			});
			inFlight.set(url, request);
			return await request;
		},
	};
}
