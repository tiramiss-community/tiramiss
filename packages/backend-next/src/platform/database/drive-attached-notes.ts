/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiDriveFile, MiNote } from 'backend-upstream/entities';
import { createDriveFolderStore } from './drive-folders.js';
import { createNoteReader, noteFactsFromRow } from './note-reader.js';
import type { ActorEmojiCache } from '../actor-emoji-cache.js';
import type { EntityManager } from 'typeorm';
import type { Redis } from 'ioredis';
import type { AttachedNotesPorts } from '../../modules/drive/attached-notes.js';
import type { NoteMediaOptions } from './note-files.js';

export function createAttachedNotesStore(manager: EntityManager, redis: Redis, media: NoteMediaOptions, idFromDate: (date: number) => string, actorEmojis?: Pick<ActorEmojiCache, 'remote'>): AttachedNotesPorts {
	return {
		readActor: createDriveFolderStore(manager, media.createdAtFromId).readActor,
		findFile: (id, ownerId) => manager.getRepository(MiDriveFile).existsBy({ id, ...(ownerId === undefined ? {} : { userId: ownerId }) }),
		async readPage(fileId, pagination, limit) {
			const query = manager.getRepository(MiNote).createQueryBuilder('note')
				.where(':file <@ note.fileIds', { file: [fileId] })
				.orderBy('note.id', pagination.order).limit(limit);
			if (pagination.sinceId) {
				query.andWhere('note.id > :sinceId', { sinceId: pagination.sinceId });
			}
			if (pagination.untilId) {
				query.andWhere('note.id < :untilId', { untilId: pagination.untilId });
			}
			return (await query.getMany()).map(note => noteFactsFromRow(note, media.createdAtFromId));
		},
		reader: createNoteReader(manager, redis, media, actorEmojis), idFromDate,
	};
}
