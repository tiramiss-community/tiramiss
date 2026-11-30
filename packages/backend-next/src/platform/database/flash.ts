/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiFlash, MiFlashLike, MiUser, MiEmoji } from 'backend-upstream/entities';
import { createHostRules } from '../../modules/federation/public.js';
import { evaluatePolicies, roleAccessFacts, selectApplicableRoles } from '../../modules/role/public.js';
import { readRoleAuthorizationFacts } from './role-authorization-facts.js';
import { readMeta } from './meta.js';
import { readNoteAuthors } from './note-authors.js';
import { readFromPrimary } from './primary-read.js';
import type { DataSource } from 'typeorm';
import type { FlashPorts, FlashRow } from '../../modules/flash/public.js';
import type { DriveFileMediaOptions } from '../../modules/drive/files-public.js';
export function createFlashStore(source: DataSource, media: DriveFileMediaOptions): Omit<FlashPorts, 'audit' | 'limit' | 'newId' | 'now'> {
	const manager = source.manager;
	const flashes = manager.getRepository(MiFlash);
	const row = (flash: MiFlash): FlashRow => ({ id: flash.id, userId: flash.userId, updatedAt: flash.updatedAt, title: flash.title, summary: flash.summary, script: flash.script, permissions: [...flash.permissions], likedCount: flash.likedCount, visibility: flash.visibility });
	return {
		createdAtFromId: media.createdAtFromId,
		async readActor(id, now) {
			const facts = await readRoleAuthorizationFacts(manager, id, media.createdAtFromId);
			const access = roleAccessFacts(id, facts, now);
			const user = await manager.getRepository(MiUser).findOneByOrFail({ id });
			return {
				isSuspended: access.isSuspended, movedToUri: user.movedToUri,
				get isModerator() {
					return access.isModerator;
				},
				get isAdministrator() {
					return access.isAdministrator;
				},
				get rateLimitFactor() {
					const roles = selectApplicableRoles(facts.roles, facts.assignments, facts.user, now);
					return evaluatePolicies({ userId: id, roles, basePolicies: facts.instance.basePolicies, uploadLimitBytes: 0 }).rateLimitFactor;
				},
			};
		},
		async find(id) {
			const flash = await flashes.findOneBy({ id });
			return flash ? row(flash) : null;
		},
		async insert(value) {
			await flashes.insert(value);
			return readFromPrimary(source, async primary => row(await primary.getRepository(MiFlash).findOneByOrFail({ id: value.id })));
		},
		async update(id, change) {
			await flashes.update(id, change);
		},
		async delete(id) {
			await flashes.delete(id);
		},
		async ownerUsername(id) {
			return (await manager.getRepository(MiUser).findOneByOrFail({ id })).username;
		},
		async load(flash, viewerId, now) {
			const meta = await readMeta(manager);
			const owner = await manager.getRepository(MiUser).findOneByOrFail({ id: flash.userId });
			const rules = createHostRules(new URL(media.url).host);
			const conditions = owner.emojis.flatMap(value => {
				const match = value.match(/^([-\w]+)(?:@([\w.-]+))?$/);
				if (!match) {
					return [];
				}
				const host = rules.emojiHost(match[2], owner.host);
				return host === null ? [] : [{ host, name: match[1] }];
			});
			const emojis = conditions.length ? await manager.getRepository(MiEmoji).findBy(conditions) : [];
			const emojiUrls = new Map(emojis.map(e => [`${e.name}@${e.host}`, e.publicUrl || e.originalUrl]));
			const authors = await readNoteAuthors(manager, [owner.id], viewerId, meta, media, now, emojiUrls, true, [owner]);
			const user = authors.get(owner.id)!.view;
			return { user, ...(viewerId ? { isLiked: await manager.getRepository(MiFlashLike).existsBy({ flashId: flash.id, userId: viewerId }) } : {}) };
		},
	};
}
