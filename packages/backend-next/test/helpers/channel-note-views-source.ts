/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiBlocking, MiChannel, MiFollowing, MiMuting, MiUser } from 'backend-upstream/entities';
import { Hono } from 'hono';
import { InputInvalid } from '../../src/modules/access/public.js';
import { createTimelineSourceBindings, loadTimelineSource } from './public-timelines-source.js';
import type { MiMeta, MiNote } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { Redis } from 'ioredis';

const directory = new URL('../fixtures/channel-note-views/', import.meta.url);

interface PackedNoteView {
	id: string;
	text: string | null;
	isHidden: boolean;
}

interface SourceEndpoint {
	handle(input: unknown, viewerId: string | null): Promise<string[] | PackedNoteView[]>;
}

type SourceConstructor = new (...args: unknown[]) => SourceEndpoint;
const source = (name: string, bindings?: Record<string, unknown>) => loadTimelineSource(directory, name, bindings);
const channelTimeline = source('channel-timeline') as { default: SourceConstructor };
const userFeatured = source('user-featured', source('is-user-related') as Record<string, unknown>) as {
	default: SourceConstructor;
	meta: { allowGet: true; cacheSec: number };
};
const { FeaturedService } = source('FeaturedService') as { FeaturedService: new (redis: Redis) => unknown };
const { NoteEntityService } = source('NoteEntityService', source('should-hide-note-by-time') as Record<string, unknown>) as {
	NoteEntityService: { prototype: {
		treatVisibility(note: object): void;
		shouldHideNote(note: object, viewerId: string | null): Promise<boolean>;
	} };
};
export const { isChannelRelated: sourceIsChannelRelated } = source('is-channel-related') as {
	isChannelRelated(note: { channelId: string | null; renote?: { channelId: string | null } | null }, ids: Set<string>, ignoreAuthor?: boolean): boolean;
};

export function createChannelNoteViewsSource(manager: EntityManager, redis: Redis, timelineRedis: Redis,
	idFromDate: (date: number) => string, createdAtFromId: (id: string) => number, meta: MiMeta) {
	const { id, notes, pack, chart, channel, fanout, query } = createTimelineSourceBindings(manager, timelineRedis, idFromDate, meta);
	const users = manager.getRepository(MiUser);
	const blockings = manager.getRepository(MiBlocking);
	const mutings = manager.getRepository(MiMuting);
	const followings = manager.getRepository(MiFollowing);
	const cache = {
		userBlockedCache: { fetch: async (id: string) => new Set((await blockings.findBy({ blockeeId: id })).map(row => row.blockerId)) },
		userMutingsCache: { fetch: async (id: string) => new Set((await mutings.findBy({ muterId: id })).map(row => row.muteeId)) },
		userFollowingsCache: { fetch: async (id: string) => Object.fromEntries((await followings.findBy({ followerId: id })).map(row => [row.followeeId, true])) },
	};
	const noteService = Object.assign(Object.create(NoteEntityService.prototype) as typeof NoteEntityService.prototype, { meta, cacheService: cache });
	const visibilityProjection = {
		packMany: (rows: MiNote[], me: { id: string } | null) => Promise.all(rows.map(async row => {
			const packed = {
				id: row.id, user: row.user, userId: row.userId, createdAt: new Date(createdAtFromId(row.id)),
				reply: row.reply, mentions: row.mentions, visibility: row.visibility, visibleUserIds: row.visibleUserIds,
			};
			noteService.treatVisibility(packed);
			const hidden = await noteService.shouldHideNote(packed, me?.id ?? null);
			return { id: row.id, text: hidden ? null : row.text, isHidden: hidden };
		})),
	};
	const timeline = new channelTimeline.default(meta, notes, manager.getRepository(MiChannel), id, pack, query, fanout, chart, channel);
	const featured = new userFeatured.default(notes, visibilityProjection, new FeaturedService(redis), cache, query);

	const app = new Hono();
	for (const [path, method] of [['/api/channels/timeline', timeline], ['/api/users/featured-notes', featured]] as const) {
		app.all(path, async context => {
			context.header('Cache-Control', 'private, max-age=0, must-revalidate');
			const get = context.req.method === 'GET';
			if (get && method === timeline) {
				return context.body(null, 405);
			}
			const input = get ? context.req.query() : await context.req.json();
			const auth = context.req.header('Authorization');
			const token = auth?.startsWith('Bearer ') ? auth.slice(7) : input.i;
			const viewer = token == null ? null : await users.findOneBy({ token });
			if (token != null && viewer === null) {
				return context.json({ error: { code: 'AUTHENTICATION_FAILED' } }, 401);
			}
			try {
				if (get && input.limit !== undefined) {
					try {
						input.limit = JSON.parse(input.limit);
					} catch {
						return context.json({ error: { code: 'INVALID_PARAM' } }, 400);
					}
				}
				const result = await method.handle(input, viewer?.id ?? null);
				if (get && viewer === null && userFeatured.meta.allowGet) {
					context.header('Cache-Control', `public, max-age=${userFeatured.meta.cacheSec}`);
				}
				return context.json(result);
			} catch (error) {
				if (error instanceof InputInvalid) {
					return context.json({ error: { code: 'INVALID_PARAM' } }, 400);
				}
				if (error instanceof Error && 'code' in error && error.code === 'NO_SUCH_CHANNEL') {
					return context.json({ error: { code: error.code, id: (error as Error & { id?: string }).id, message: error.message } }, 400);
				}
				return context.json({ error: { code: 'INTERNAL_ERROR' } }, 500);
			}
		});
	}
	return app;
}
