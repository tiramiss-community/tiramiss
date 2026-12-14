/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiNote } from 'backend-upstream/entities';
import { Brackets } from 'typeorm';
import { prepareJoinedNotePage } from './joined-note-page.js';
import { applyBaseNoteFilters, applyNoteVisibility } from './note-query-filters.js';
import type { NoteMediaOptions } from './note-files.js';
import type { MiNoteSearchFilters, MiNoteSearchPorts } from '../../modules/search/notes.js';
import type { ActorEmojiCache } from '../actor-emoji-cache.js';
import type { EntityManager, SelectQueryBuilder } from 'typeorm';
import type { Redis } from 'ioredis';

function applyTextFilters(query: SelectQueryBuilder<MiNote>, filters: Extract<MiNoteSearchFilters, { kind: 'fulltext' }>) {
	const { provider, userId, channelId, host, rangeStartId, rangeEndId } = filters;
	if (userId) {
		query.andWhere('note.userId = :userId', { userId });
	} else if (channelId) {
		query.andWhere('note.channelId = :channelId', { channelId });
	}
	if (provider === 'sqlPgroonga') {
		query.andWhere('note.text &@~ :searchText', { searchText: filters.query });
	} else {
		const literal = filters.query.toLowerCase().replace(/([\\%_])/g, '\\$1');
		query.andWhere('LOWER(note.text) LIKE :searchText', { searchText: `%${literal}%` });
	}
	if (host === '.') {
		query.andWhere('note.userHost IS NULL');
	} else if (host) {
		query.andWhere('note.userHost = :host', { host });
	}
	if (rangeStartId !== undefined) {
		query.andWhere('note.id > :rangeStartId', { rangeStartId });
	}
	if (rangeEndId !== undefined) {
		query.andWhere('note.id < :rangeEndId', { rangeEndId });
	}
}

function applyTagFilters(query: SelectQueryBuilder<MiNote>, filters: Extract<MiNoteSearchFilters, { kind: 'tags' }>) {
	query.andWhere(new Brackets(qb => {
		filters.groups.forEach((group, index) => {
			// Containment requires all tags in a group. Each OR branch binds its own array.
			const parameter = `tags${index}`;
			qb.orWhere(`:${parameter} <@ note.tags`, { [parameter]: group });
		});
	}));
	if (filters.reply != null) {
		query.andWhere(filters.reply ? 'note.replyId IS NOT NULL' : 'note.replyId IS NULL');
	}
	if (filters.renote != null) {
		query.andWhere(filters.renote ? 'note.renoteId IS NOT NULL' : 'note.renoteId IS NULL');
	}
	if (filters.withFiles) {
		query.andWhere("note.fileIds != '{}'");
	}
	if (filters.poll != null) {
		query.andWhere('note.hasPoll = :hasPoll', { hasPoll: filters.poll });
	}
}

export function createNoteSearchReader(
	manager: EntityManager,
	redis: Redis,
	options: NoteMediaOptions,
	actorEmojis: Pick<ActorEmojiCache, 'remote'>,
	readSettings: () => Promise<{ blockedHosts: readonly string[]; ugcVisibilityForVisitor: 'all' | 'local' | 'none' }>,
): MiNoteSearchPorts['readPage'] {
	return async (filters, page, limit, viewerId) => {
		const settings = await readSettings();
		const query = manager.getRepository(MiNote).createQueryBuilder('note')
			.innerJoinAndSelect('note.user', 'author')
			.leftJoinAndSelect('note.reply', 'reply')
			.leftJoinAndSelect('note.renote', 'renote')
			.leftJoinAndSelect('reply.user', 'replyAuthor')
			.leftJoinAndSelect('renote.user', 'renoteAuthor')
			.orderBy('note.id', page.order)
			.limit(limit);
		if (page.sinceId) {
			query.andWhere('note.id > :sinceId', { sinceId: page.sinceId });
		}
		if (page.untilId) {
			query.andWhere('note.id < :untilId', { untilId: page.untilId });
		}
		applyNoteVisibility(query, manager, settings.ugcVisibilityForVisitor, viewerId);
		if (viewerId === null && settings.ugcVisibilityForVisitor === 'local') {
			query.andWhere('note.userHost IS NULL');
		}
		applyBaseNoteFilters(query, manager, settings.blockedHosts, viewerId);
		if (filters.kind === 'fulltext') {
			applyTextFilters(query, filters);
		} else {
			applyTagFilters(query, filters);
		}

		const rows = await query.getMany();
		const { roots, selected, reader } = prepareJoinedNotePage(rows, manager, redis, options, actorEmojis);
		return {
			roots: roots.map((note, index) => ({
				note,
				hasJoinedReply: rows[index].reply != null,
				joinedRenote: selected.get(rows[index].renote?.id ?? '') ?? null,
			})),
			reader,
		};
	};
}
