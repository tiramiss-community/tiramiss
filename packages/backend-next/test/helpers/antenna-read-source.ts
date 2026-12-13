/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Hono } from 'hono';
import { MiAntenna, MiChannelMuting } from 'backend-upstream/entities';
import { InputInvalid } from '../../src/modules/access/public.js';
import { ApiError, createPinnedNoteServices, loadPinnedNoteSource } from './related-notes-source.js';
import type { PinnedNotesEndpoint } from './related-notes-source.js';
import type { MiMeta } from 'backend-upstream/entities';
import type { Redis } from 'ioredis';
import type { EntityManager } from 'typeorm';
import type { createIdCodec } from '../../src/platform/id-codec.js';

const load = <T>(name: string, bindings?: Record<string, unknown>) => loadPinnedNoteSource<T>('antenna-read', name, bindings);
type SourceEndpoint = {
	default: new (...ports: unknown[]) => PinnedNotesEndpoint;
	meta: { requireCredential: boolean; prohibitMoved?: boolean; kind: string };
};
const { FanoutTimelineService } = load<{ FanoutTimelineService: new (...ports: unknown[]) => unknown }>('FanoutTimelineService');
const { ChannelMutingService } = load<{ ChannelMutingService: { prototype: object } }>('ChannelMutingService');

export function createAntennaReadSource(manager: EntityManager, ids: ReturnType<typeof createIdCodec>, meta: MiMeta, reactions: Redis, timelines: Redis,
	publishInternalEvent: (type: string, body: MiAntenna) => void,
) {
	const pending: Promise<unknown>[] = [];
	const { notes, users, query, packer, idService } = createPinnedNoteServices(manager, ids, meta, reactions);
	const rem = load<SourceEndpoint>('remove-note', { ApiError });
	const read = load<SourceEndpoint>('notes', { ApiError, trackPromise: (work: Promise<unknown>) => pending.push(work) });
	const antennas = manager.getRepository(MiAntenna);
	const fanout = new FanoutTimelineService(timelines, idService);
	const channels = Object.assign(Object.create(ChannelMutingService.prototype), { channelMutingRepository: manager.getRepository(MiChannelMuting) });
	const app = new Hono();
	for (const [name, source, handler] of [
		['notes', read, new read.default(notes, antennas, idService, packer, query, fanout, { publishInternalEvent }, channels)],
		['remove-note', rem, new rem.default(antennas, fanout)],
	] as const) {
		app.post(`/api/antennas/${name}`, async c => {
			const input = await c.req.json();
			const owner = input.i ? await users.findOneBy({ token: input.i }) : null;
			if (source.meta.requireCredential && !owner) {
				return c.json({ error: { code: 'CREDENTIAL_REQUIRED' } }, 401);
			}
			if (owner?.isSuspended) {
				return c.json({ error: { code: 'YOUR_ACCOUNT_SUSPENDED' } }, 403);
			}
			if (source.meta.prohibitMoved && owner?.movedToUri) {
				return c.json({ error: { code: 'YOUR_ACCOUNT_MOVED' } }, 403);
			}
			try {
				const result = await handler.handle(input, owner);
				return result === undefined ? c.body(null, 204) : c.json(result);
			} catch (error) {
				if (error instanceof ApiError) {
					const { message, code, id, kind } = error;
					return c.json({ error: { message, code, id, kind } }, 400);
				}
				if (error instanceof InputInvalid) {
					return c.json({ error: { code: 'INVALID_PARAM' } }, 400);
				}
				return c.json({ error: { code: 'INTERNAL_ERROR' } }, 500);
			} finally {
				await Promise.allSettled(pending.splice(0));
			}
		});
	}
	return app;
}
