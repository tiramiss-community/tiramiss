/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { In } from 'typeorm';
import { MiChatRoom, MiChatRoomInvitation, MiChatRoomMembership, MiEmoji, MiUser } from 'backend-upstream/entities';
import { createHostRules } from '../../modules/federation/public.js';
import { readNoteAuthors } from './note-authors.js';
import { readMeta } from './meta.js';
import type { EntityManager } from 'typeorm';
import type { ChatRoom, ChatRoomPorts } from '../../modules/chat/rooms.js';

function roomRow(room: MiChatRoom): ChatRoom {
	const { id, name, description, ownerId } = room;
	return { id, name, description, ownerId };
}

export function createChatRoomStore(manager: EntityManager, options: { url: string; createdAtFromId(id: string): number }): Pick<ChatRoomPorts,
	'find' | 'findForDelete' | 'insert' | 'update' | 'delete' | 'list' | 'readViewerState' | 'readMemberIds' | 'readOwners'> {
	const rooms = manager.getRepository(MiChatRoom);
	const memberships = manager.getRepository(MiChatRoomMembership);
	const invitations = manager.getRepository(MiChatRoomInvitation);
	const rules = createHostRules(new URL(options.url).host);
	return {
		async find(id, ownerId) {
			const room = await rooms.findOneBy({ id, ...(ownerId === undefined ? {} : { ownerId }) });
			return room === null ? null : roomRow(room);
		},
		async findForDelete(id) {
			const room = await rooms.findOne({
				where: { id },
				relations: { owner: true },
				select: { id: true, name: true, description: true, ownerId: true, isArchived: true, owner: { id: true, username: true, host: true } },
			});
			if (room === null) {
				return null;
			}
			const owner = room.owner === null ? null : { id: room.owner.id, username: room.owner.username, host: room.owner.host };
			return { ...roomRow(room), isArchived: room.isArchived, owner };
		},
		async insert(room) {
			await rooms.insert(room);
		},
		async update(id, ownerId, change) {
			const result = await rooms.createQueryBuilder().update().set(change).where({ id, ownerId }).returning('*').execute();
			const updated = (result.raw as MiChatRoom[])[0];
			return updated === undefined ? null : roomRow(updated);
		},
		async delete(id) {
			await rooms.delete(id);
		},
		async list(ownerId, limit, page) {
			const query = rooms.createQueryBuilder('room').where('room.ownerId = :ownerId', { ownerId });
			if (page.sinceId) {
				query.andWhere('room.id > :sinceId', { sinceId: page.sinceId });
			}
			if (page.untilId) {
				query.andWhere('room.id < :untilId', { untilId: page.untilId });
			}
			return (await query.orderBy('room.id', page.order).take(limit).getMany()).map(roomRow);
		},
		async readViewerState(roomId, userId) {
			const membership = await memberships.findOneBy({ roomId, userId });
			const invitationExists = await invitations.existsBy({ roomId, userId });
			return { isMember: membership !== null, isMuted: membership?.isMuted ?? false, invitationExists };
		},
		async readMemberIds(roomId) {
			return (await memberships.find({ where: { roomId }, select: { userId: true } })).map(row => row.userId);
		},
		async readOwners(ids, viewerId, now) {
			const owners = await manager.getRepository(MiUser).findBy({ id: In(ids) });
			const conditions = owners.flatMap(owner => owner.emojis.flatMap(value => {
				const match = value.match(/^([-\w]+)(?:@([\w.-]+))?$/);
				if (match === null) {
					return [];
				}
				const host = rules.emojiHost(match[2], owner.host);
				return host === null ? [] : [{ host, name: match[1] }];
			}));
			const unique = [...new Map(conditions.map(value => [`${value.name}@${value.host}`, value])).values()];
			const emojis = unique.length ? await manager.getRepository(MiEmoji).findBy(unique) : [];
			const emojiUrls = new Map(emojis.map(emoji => [`${emoji.name}@${emoji.host}`, emoji.publicUrl || emoji.originalUrl]));
			const meta = await readMeta(manager);
			const authors = await readNoteAuthors(manager, ids, viewerId, meta, options, now, emojiUrls, true, owners);
			return new Map([...authors].map(([id, author]) => [id, author.view]));
		},
	};
}
