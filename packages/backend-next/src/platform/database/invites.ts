/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { In, MoreThan } from 'typeorm';
import { MiRegistrationTicket, MiUser, MiEmoji } from 'backend-upstream/entities';
import { readMeta } from './meta.js';
import { readNoteAuthors } from './note-authors.js';
import { createHostRules } from '../../modules/federation/public.js';
import type { EntityManager } from 'typeorm';
import type { InvitePorts } from '../../modules/invite/public.js';
export function createInviteStore(manager: EntityManager, options: { url: string; createdAtFromId(id: string): number }): Pick<InvitePorts, 'count' | 'insert' | 'find' | 'delete' | 'list' | 'loadUsers'> {
	const tickets = manager.getRepository(MiRegistrationTicket);
	return {
		count: (createdById, afterId) => tickets.countBy({ createdById, id: MoreThan(afterId) }),
		async insert(row) {
			await tickets.insert(row);
			return tickets.findOneByOrFail({ id: row.id });
		},
		find: id => tickets.findOneBy({ id }),
		async delete(id) {
			await tickets.delete(id);
		},
		list(createdById, pagination, limit) {
			const query = tickets.createQueryBuilder('ticket').where('ticket.createdById = :createdById', { createdById });
			if (pagination.sinceId) {
				query.andWhere('ticket.id > :sinceId', { sinceId: pagination.sinceId });
			}
			if (pagination.untilId) {
				query.andWhere('ticket.id < :untilId', { untilId: pagination.untilId });
			}
			return query.orderBy('ticket.id', pagination.order).limit(limit).getMany();
		},
		async loadUsers(rows, viewerId, now) {
			const ids = [...new Set(rows.flatMap(row => [row.createdById, row.usedById]).filter((id): id is string => id !== null))];
			if (!ids.length) {
				return new Map();
			}
			const users = await manager.getRepository(MiUser).findBy({ id: In(ids) });
			const rules = createHostRules(new URL(options.url).host);
			const conditions = users.flatMap(user => user.emojis.flatMap(value => {
				const match = value.match(/^([-\w]+)(?:@([\w.-]+))?$/);
				const host = match ? rules.emojiHost(match[2], user.host) : null;
				return match && host !== null ? [{ host, name: match[1] }] : [];
			}));
			const emojis = conditions.length ? await manager.getRepository(MiEmoji).findBy(conditions) : [];
			const urls = new Map(emojis.map(emoji => [`${emoji.name}@${emoji.host}`, emoji.publicUrl || emoji.originalUrl]));
			const authors = await readNoteAuthors(manager, ids, viewerId, await readMeta(manager), options, now, urls, true, users);
			return new Map([...authors].map(([id, author]) => [id, author.view]));
		},
	};
}
