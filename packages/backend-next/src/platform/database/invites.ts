/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { In, MoreThan } from 'typeorm';
import { MiRegistrationTicket, MiUser, MiEmoji } from 'backend-upstream/entities';
import { createHostRules } from '../../modules/federation/public.js';
import { readMeta } from './meta.js';
import { readNoteAuthors } from './note-authors.js';
import { readFromPrimary } from './primary-read.js';
import type { DataSource } from 'typeorm';
import type { AdminInviteListInput } from '../../modules/invite/admin.js';
import type { InvitePorts, InviteRow } from '../../modules/invite/public.js';

function toInviteRow(ticket: MiRegistrationTicket): InviteRow {
	const { id, code, expiresAt, createdById, usedById, usedAt, pendingUserId } = ticket;
	return { id, code, expiresAt, createdById, usedById, usedAt, pendingUserId };
}

export function createInviteStore(source: DataSource, options: { url: string; createdAtFromId(id: string): number }): Pick<InvitePorts, 'count' | 'insert' | 'find' | 'delete' | 'list' | 'loadUsers'> & { listAdmin(input: AdminInviteListInput, now: number): Promise<InviteRow[]> } {
	const manager = source.manager;
	const tickets = manager.getRepository(MiRegistrationTicket);
	const selectedUsers = new WeakMap<InviteRow, readonly MiUser[]>();
	return {
		count: (createdById, afterId) => tickets.countBy({ createdById, id: MoreThan(afterId) }),
		async insert(row) {
			await tickets.insert(row);
			return readFromPrimary(source, async primary => toInviteRow(await primary.getRepository(MiRegistrationTicket).findOneByOrFail({ id: row.id })));
		},
		async find(id) {
			const ticket = await tickets.findOneBy({ id });
			return ticket ? toInviteRow(ticket) : null;
		},
		async delete(id) {
			await tickets.delete(id);
		},
		async list(createdById, pagination, limit) {
			const query = tickets.createQueryBuilder('ticket').where('ticket.createdById = :createdById', { createdById })
				.leftJoinAndSelect('ticket.createdBy', 'createdBy').leftJoinAndSelect('ticket.usedBy', 'usedBy');
			if (pagination.sinceId) {
				query.andWhere('ticket.id > :sinceId', { sinceId: pagination.sinceId });
			}
			if (pagination.untilId) {
				query.andWhere('ticket.id < :untilId', { untilId: pagination.untilId });
			}
			const rows = await query.orderBy('ticket.id', pagination.order).limit(limit).getMany();
			return rows.map(ticket => {
				const row = toInviteRow(ticket);
				selectedUsers.set(row, [ticket.createdBy, ticket.usedBy].filter((user): user is MiUser => user != null));
				return row;
			});
		},
		async listAdmin(input, now) {
			const query = tickets.createQueryBuilder('ticket')
				.leftJoinAndSelect('ticket.createdBy', 'createdBy').leftJoinAndSelect('ticket.usedBy', 'usedBy');
			if (input.type === 'unused' || input.type === 'used') {
				query.andWhere(`ticket.usedBy IS ${input.type === 'used' ? 'NOT ' : ''}NULL`);
			} else if (input.type === 'expired') {
				query.andWhere('ticket.expiresAt < :now', { now: new Date(now) });
			}
			switch (input.sort) {
				case '-createdAt': query.orderBy('ticket.id', 'ASC'); break;
				case '+usedAt': query.orderBy('ticket.usedAt', 'DESC', 'NULLS LAST'); break;
				case '-usedAt': query.orderBy('ticket.usedAt', 'ASC', 'NULLS FIRST'); break;
				default: query.orderBy('ticket.id', 'DESC'); break;
			}
			const rows = await query.limit(input.limit).offset(input.offset).getMany();
			return rows.map(ticket => {
				const row = toInviteRow(ticket);
				selectedUsers.set(row, [ticket.createdBy, ticket.usedBy].filter((user): user is MiUser => user != null));
				return row;
			});
		},
		async loadUsers(rows, viewerId, now) {
			const ids = [...new Set(rows.flatMap(row => [row.createdById, row.usedById]).filter((id): id is string => id !== null))];
			if (!ids.length) {
				return new Map();
			}
			// Preserve the users selected with the ticket even if a later mutation deletes or edits them.
			const selected = [...new Map(rows.flatMap(row => selectedUsers.get(row) ?? []).map(user => [user.id, user])).values()];
			const known = new Set(selected.map(user => user.id));
			const missing = ids.filter(id => !known.has(id));
			const users = [...selected, ...(missing.length ? await manager.getRepository(MiUser).findBy({ id: In(missing) }) : [])];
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
