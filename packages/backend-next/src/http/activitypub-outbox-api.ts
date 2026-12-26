/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import accepts from 'accepts';
import { Hono } from 'hono';
import { apContext } from '../modules/federation/public.js';
import { readRawQuery } from './raw-query.js';
import type { Context } from 'hono';
import type { IncomingMessage } from 'node:http';
import type { NotePublicationRow, OutboxBounds } from '../modules/federation/public.js';
import type { Logger } from '../application/logger.js';

const activity = 'application/activity+json; charset=utf-8';
const ld = 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"; charset=utf-8';

function routerError(c: Context, status: 400 | 414) {
	return c.body(JSON.stringify({ statusCode: status, error: 'Bad Request', message: 'Bad Request' }), status, { 'Content-Type': 'application/json' });
}

function responseType(c: Context) {
	const negotiation = accepts({ headers: { accept: c.req.header('accept') } } as IncomingMessage);
	c.header('Content-Type', negotiation.type([activity, ld]) === ld ? ld : activity);
}

export function createActivityPubOutboxApi(parts: {
	federationEnabled(): Promise<boolean>;
	readOutbox(id: string, page: boolean, bounds: OutboxBounds): Promise<Record<string, unknown> | null>;
	readLocalActivityNote(id: string): Promise<NotePublicationRow | null>;
	renderActivity(note: NotePublicationRow): Promise<Record<string, unknown>>;
	logger: Pick<Logger, 'error'>;
}): Hono {
	const app = new Hono();
	for (const route of ['outbox', 'activity'] as const) {
		const path = route === 'outbox' ? '/users/:user/outbox' : '/notes/:note/activity';
		const handler = async (c: Context) => {
			let id: string;
			try {
				id = decodeURIComponent(new URL(c.req.url).pathname.split('/')[2]);
			} catch {
				return routerError(c, 400);
			}
			if (id.length > 100) {
				return routerError(c, 414);
			}
			c.header('Access-Control-Allow-Headers', 'Accept');
			c.header('Access-Control-Allow-Methods', 'GET, OPTIONS');
			c.header('Access-Control-Allow-Origin', '*');
			c.header('Access-Control-Expose-Headers', 'Vary');
			if (route === 'activity') {
				c.header('Vary', 'Accept');
			}
			try {
				if (!await parts.federationEnabled()) {
					return c.body(null, 403);
				}
				if (route === 'activity') {
					const note = await parts.readLocalActivityNote(id);
					if (note === null) {
						return c.body(null, 404);
					}
					c.header('Cache-Control', 'public, max-age=180');
					responseType(c);
					return c.body(JSON.stringify({ '@context': apContext, ...await parts.renderActivity(note) }));
				}
				const { page: pageParam, since_id: sinceId, until_id: untilId } = readRawQuery(c.req.url);
				if (Array.isArray(sinceId) || Array.isArray(untilId) || (sinceId !== undefined && untilId !== undefined)) {
					return c.body(null, 400);
				}
				const page = pageParam === 'true';
				const result = await parts.readOutbox(id, page, { sinceId: sinceId ?? null, untilId: untilId ?? null });
				if (result === null) {
					return c.body(null, 404);
				}
				if (!page) {
					c.header('Cache-Control', 'public, max-age=180');
				}
				responseType(c);
				return c.body(JSON.stringify(result));
			} catch {
				parts.logger.error('activitypub-publication.failed', { classification: 'unexpected-failure', route });
				c.header('Content-Type', 'application/json; charset=utf-8');
				return c.body(JSON.stringify({ statusCode: 500, error: 'Internal Server Error', message: 'Internal Server Error' }), 500);
			}
		};
		app.get(path, handler);
		// Hono's regexp router cannot capture an empty parameter; the source accepts it.
		const emptyPath = route === 'outbox' ? '/users//outbox' : '/notes//activity';
		app.get(emptyPath, handler);
		const options = (c: Context) => {
			try {
				decodeURIComponent(new URL(c.req.url).pathname.split('/')[2]);
			} catch {
				return routerError(c, 400);
			}
			return c.body(JSON.stringify({ statusCode: 404, error: 'Not Found', message: 'Not Found' }), 404, { 'Content-Type': 'application/json; charset=utf-8' });
		};
		app.options(emptyPath, options);
		app.options(path, options);
	}
	return app;
}
