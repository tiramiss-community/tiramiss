/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MoreThan } from 'typeorm';
import { MiBubbleGameRecord, MiEmoji } from 'backend-upstream/entities';
import { evaluatePolicies, roleAccessFacts, selectApplicableRoles } from '../../modules/role/public.js';
import { createHostRules } from '../../modules/federation/public.js';
import { readRoleAuthorizationFacts } from './role-authorization-facts.js';
import { readMeta } from './meta.js';
import { readNoteAuthors } from './note-authors.js';
import type { EntityManager } from 'typeorm';
import type { BubbleGamePorts } from '../../modules/bubble-game/public.js';
export function createBubbleGameStore(manager: EntityManager, options: { url: string; createdAtFromId(id: string): number }): Omit<BubbleGamePorts, 'limit' | 'newId'> {
	const records = manager.getRepository(MiBubbleGameRecord);
	return {
		async readActor(id, now) {
			const facts = await readRoleAuthorizationFacts(manager, id, options.createdAtFromId);
			const access = roleAccessFacts(id, facts, now);
			const roles = selectApplicableRoles(facts.roles, facts.assignments, facts.user, now);
			return { ...access, rateLimitFactor: evaluatePolicies({ userId: id, roles, basePolicies: facts.instance.basePolicies, uploadLimitBytes: 0 }).rateLimitFactor };
		},
		async insert(row) {
			await records.insert(row);
		},
		async ranking(gameMode, after, now) {
			const rows = await records.find({ where: { gameMode, seededAt: MoreThan(after) }, order: { score: 'DESC' }, take: 10, relations: { user: true } });
			if (!rows.length) {
				return [];
			}
			const users = rows.map(row => row.user!);
			const rules = createHostRules(new URL(options.url).host);
			const conditions = users.flatMap(user => user.emojis.flatMap(value => {
				const match = value.match(/^([-\w]+)(?:@([\w.-]+))?$/);
				if (!match) {
					return [];
				}
				const host = rules.emojiHost(match[2], user.host);
				return host === null ? [] : [{ host, name: match[1] }];
			}));
			const unique = [...new Map(conditions.map(value => [`${value.name}@${value.host}`, value])).values()];
			const emojis = unique.length ? await manager.getRepository(MiEmoji).findBy(unique) : [];
			const urls = new Map(emojis.map(emoji => [`${emoji.name}@${emoji.host}`, emoji.publicUrl || emoji.originalUrl]));
			const authors = await readNoteAuthors(manager, users.map(user => user.id), null, await readMeta(manager), options, now, urls, true, users);
			return rows.map(row => ({ id: row.id, score: row.score, user: authors.get(row.userId)!.view }));
		},
	};
}
