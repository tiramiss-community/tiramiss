/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import accepts from 'accepts';
import { Hono } from 'hono';
import { readRawQuery } from './raw-query.js';
import type { IncomingMessage } from 'node:http';
import { FollowCollectionNotFoundError, FollowCollectionPrivateError } from '../modules/federation/public.js';
import type { FollowCollectionDirection, FollowCollectionResult } from '../modules/federation/public.js';
import type { Logger } from '../application/logger.js';

const activity = 'application/activity+json; charset=utf-8';
const ld = 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"; charset=utf-8';

export function createActivityPubFollowCollectionsApi(parts: {
	federationEnabled(): Promise<boolean>;
	readCollection(id: string, direction: FollowCollectionDirection, page: boolean, cursor?: string): Promise<FollowCollectionResult>;
	logger: Pick<Logger, 'error'>;
}): Hono {
	const app = new Hono();
	for (const direction of ['followers', 'following'] as const) {
		const path = `/users/:id/${direction}`;
		app.get(path, async c => {
			let id: string;
			try {
				// Hono's decoded param can retain invalid escapes; the pinned router rejects the raw component before route hooks.
				id = decodeURIComponent(new URL(c.req.url).pathname.split('/')[2]);
			} catch {
				return c.body(JSON.stringify({ statusCode: 400, error: 'Bad Request', message: 'Bad Request' }), 400, { 'Content-Type': 'application/json' });
			}
			c.header('Access-Control-Allow-Headers', 'Accept');
			c.header('Access-Control-Allow-Methods', 'GET, OPTIONS');
			c.header('Access-Control-Allow-Origin', '*');
			c.header('Access-Control-Expose-Headers', 'Vary');
			try {
				if (!await parts.federationEnabled()) {
					return c.body(null, 403);
				}
				const query = readRawQuery(c.req.url);
				if (Array.isArray(query.cursor)) {
					return c.body(null, 400);
				}
				const page = query.page === 'true';
				const result = await parts.readCollection(id, direction, page, query.cursor);
				if (!page) {
					c.header('Cache-Control', 'public, max-age=180');
				}
				const negotiation = accepts({ headers: { accept: c.req.header('accept') } } as IncomingMessage);
				c.header('Content-Type', negotiation.type([activity, ld]) === ld ? ld : activity);
				return c.body(JSON.stringify(result.collection));
			} catch (error) {
				if (error instanceof FollowCollectionNotFoundError) {
					return c.body(null, 404);
				}
				if (error instanceof FollowCollectionPrivateError) {
					c.header('Cache-Control', 'public, max-age=30');
					return c.body(null, 403);
				}
				parts.logger.error('activitypub-publication.failed', { classification: 'unexpected-failure', route: direction });
				c.header('Content-Type', 'application/json; charset=utf-8');
				return c.body(JSON.stringify({ statusCode: 500, error: 'Internal Server Error', message: 'Internal Server Error' }), 500);
			}
		});
		// The pinned plugin registers GET (including HEAD), with no OPTIONS handler or CORS hook on its fallback.
		app.options(path, c => c.body(JSON.stringify({ statusCode: 404, error: 'Not Found', message: 'Not Found' }), 404, { 'Content-Type': 'application/json; charset=utf-8' }));
	}
	return app;
}
