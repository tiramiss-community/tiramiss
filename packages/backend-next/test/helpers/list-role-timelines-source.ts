/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiRole, MiUserList, MiUserListMembership } from 'backend-upstream/entities';
import { createTimelineSourceBindings, loadTimelineSource } from './public-timelines-source.js';
import { createPinnedNoteServices } from './related-notes-source.js';
import type { createIdCodec } from '../../src/platform/id-codec.js';
import type { MiMeta } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { Redis } from 'ioredis';

const directory = new URL('../fixtures/list-role-timelines/', import.meta.url);
export interface TimelineNoteView {
	id: string;
	text: string | null;
	isHidden?: boolean;
	myReaction?: string;
	reply?: TimelineNoteView;
	renote?: TimelineNoteView;
}
type EndpointClass = new (...args: unknown[]) => { handle(input: unknown, viewer: string): Promise<TimelineNoteView[]> };
const { default: UserListTimeline } = loadTimelineSource(directory, 'user-list-timeline') as { default: EndpointClass };
const { default: RoleNotes } = loadTimelineSource(directory, 'role-notes') as { default: EndpointClass };

export function createListRoleTimelineSource(manager: EntityManager, redis: Redis, codec: ReturnType<typeof createIdCodec>, meta: MiMeta, reactions: Redis) {
	const { notes, chart, id, fanout, query, channel, lists } = createTimelineSourceBindings(manager, redis, codec.newId, meta);
	const { packer } = createPinnedNoteServices(manager, codec, meta, reactions);
	// FanoutTimelineEndpointService calls its own packer after applying the Redis candidate filters.
	Object.assign(fanout as object, { noteEntityService: packer });
	return {
		list: new UserListTimeline(meta, notes, manager.getRepository(MiUserList), manager.getRepository(MiUserListMembership), packer, chart, id, fanout, query, channel),
		role: new RoleNotes(redis, notes, manager.getRepository(MiRole), id, packer, query, lists, channel),
	};
}
