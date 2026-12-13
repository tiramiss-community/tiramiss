/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Any } from 'typeorm';
import { MiUser, MiUserProfile, MiUserNotePining, MiUserSecurityKey } from 'backend-upstream/entities';
import { readNotePlan, renderNote } from '../../modules/note/public.js';
import { roleAccessFacts } from '../../modules/role/public.js';
import { userRelationsFromMaterials } from '../../modules/user-relation/public.js';
import { readNoteAuthors } from './note-authors.js';
import { createUserRelationStore } from './user-relation.js';
import { createUserMemoReader } from './user-memo.js';
import { readRoleAuthorizationFacts } from './role-authorization-facts.js';
import { readMeta } from './meta.js';
import { settleAll } from '../settle-all.js';
import type { EntityManager } from 'typeorm';
import type { ActorEmojiCache } from '../actor-emoji-cache.js';
import type { NoteFacts, NoteFactsReader } from '../../modules/note/public.js';
import type { DetailedUserMaterials } from '../../modules/user-detail/public.js';

export function createDetailedUserStore(manager: EntityManager, options: {
	url: string;
	createdAtFromId(id: string): number;
	emojis: Pick<ActorEmojiCache, 'remote'>;
	notes: NoteFactsReader;
	readPage(pageId: string, viewerId: string | null, now: number): Promise<DetailedUserMaterials['pinnedPage']>;
	fetchPerson(uri: string): Promise<string | null>;
	resolvePerson(uri: string): Promise<string | null>;
}) {
	const users = manager.getRepository(MiUser);
	const profiles = manager.getRepository(MiUserProfile);
	const relation = createUserRelationStore(manager).reader;
	const memos = createUserMemoReader(manager);
	const keys = manager.getRepository(MiUserSecurityKey);
	const host = new URL(options.url).host;
	const roleFacts = (id: string) => readRoleAuthorizationFacts(manager, id, options.createdAtFromId);

	async function readPins(ids: string[], viewerId: string | null, now: number): Promise<DetailedUserMaterials['pinnedNotes']> {
		if (ids.length === 0) {
			return [];
		}
		let notes: Map<string, NoteFacts>;
		try {
			notes = await readNotePlan(ids, options.notes.readNotes);
		} catch (error) {
			// Several valid roots can exceed the shared Note graph budget together.
			if (!(error instanceof Error) || error.message !== 'NOTE_READ_BUDGET' || ids.length === 1) {
				throw error;
			}
			const middle = Math.ceil(ids.length / 2);
			const first = await readPins(ids.slice(0, middle), viewerId, now);
			return first.concat(await readPins(ids.slice(middle), viewerId, now));
		}
		const materials = await options.notes.readMaterials(notes, viewerId, now);
		return ids.flatMap(id => notes.has(id) ? [{ id, view: renderNote(id, materials, viewerId, now) }] : []);
	}

	async function read(users: MiUser[], viewerId: string | null, now: number, many: boolean): Promise<DetailedUserMaterials[]> {
		if (users.length === 0) {
			return [];
		}
		const ids = users.map(user => user.id);
		const [meta, emojiUrls, related, viewerRole, profileRows, pins] = await settleAll([
			readMeta(manager),
			options.emojis.remote(users, host),
			viewerId !== null && ids.some(id => id !== viewerId) ? relation.read(viewerId) : null,
			viewerId === null ? null : roleFacts(viewerId),
			profiles.find({
				where: { userId: Any(ids) },
				select: {
					userId: true, url: true, description: true, location: true, birthday: true, lang: true, fields: true,
					verifiedLinks: true, pinnedPageId: true, publicReactions: true, followersVisibility: true, followingVisibility: true,
					followedMessage: true, moderationNote: true, twoFactorEnabled: true, usePasswordLessLogin: true,
				},
			}),
			// Source packMany supplies an empty pin map for anonymous callers. Single pack still loads pins.
			many && viewerId === null ? [] : manager.getRepository(MiUserNotePining).createQueryBuilder('pin')
				.innerJoin('pin.note', 'note')
				.where({ userId: Any(ids) })
				.orderBy('pin.id', 'DESC')
				.getMany(),
		]);
		const userProfiles = new Map(profileRows.map(profile => [profile.userId, profile]));
		const pinsByUser = new Map<string, string[]>();
		for (const pin of pins) {
			const userPins = pinsByUser.get(pin.userId) ?? [];
			userPins.push(pin.noteId);
			pinsByUser.set(pin.userId, userPins);
		}
		const viewerIsModerator = viewerRole !== null && roleAccessFacts(viewerRole.user.userId, viewerRole, now).isModerator;
		const relations = related === null ? null : userRelationsFromMaterials(ids, related);
		const lite = await readNoteAuthors(manager, ids, viewerId, meta, options, now, emojiUrls, true, users);

		return settleAll(users.map(async user => {
			const profile = userProfiles.get(user.id);
			if (!profile) {
				throw new Error(`User profile for ${user.id} is missing`);
			}
			const self = user.id === viewerId;
			const aliases = user.alsoKnownAs ?? [];
			const [targetRole, memo, pinnedNotes, pinnedPage, securityKeys, movedTo, resolvedAliases] = await settleAll([
				self ? viewerRole! : roleFacts(user.id),
				memos.read(viewerId, user.id),
				readPins(pinsByUser.get(user.id) ?? [], viewerId, now),
				profile.pinnedPageId ? options.readPage(profile.pinnedPageId, viewerId, now) : null,
				(self || viewerIsModerator) && profile.twoFactorEnabled ? keys.existsBy({ userId: user.id }) : false,
				user.movedToUri ? options.resolvePerson(user.movedToUri).catch(() => null) : null,
				Promise.all(aliases.map(uri => options.fetchPerson(uri).catch(() => null))),
			]);
			return {
				lite: lite.get(user.id)!.view,
				user: {
					uri: user.uri,
					updatedAt: user.updatedAt,
					lastFetchedAt: user.lastFetchedAt,
					bannerId: user.bannerId,
					bannerUrl: user.bannerUrl,
					bannerBlurhash: user.bannerBlurhash,
					chatScope: user.chatScope,
				},
				profile: { ...profile },
				roleFacts: targetRole,
				relation: self ? undefined : relations?.get(user.id),
				viewerId,
				viewerIsModerator,
				memo,
				securityKeys,
				pinnedNotes,
				pinnedPage,
				movedTo,
				alsoKnownAs: aliases.length === 0 ? null : resolvedAliases.filter(id => id !== null),
			};
		}));
	}

	return {
		async readOne(id: string, viewerId: string | null, now: number) {
			const user = await users.findOneByOrFail({ id });
			const [materials] = await read([user], viewerId, now, false);
			return materials;
		},
		async readMany(ids: readonly string[], viewerId: string | null, now: number) {
			if (ids.length === 0) {
				return [];
			}
			const rows = await users.findBy({ id: Any([...ids]) });
			const byId = new Map(rows.map(user => [user.id, user]));
			return read([...new Set(ids)].flatMap(id => {
				const user = byId.get(id);
				return user ? [user] : [];
			}), viewerId, now, true);
		},
	};
}
