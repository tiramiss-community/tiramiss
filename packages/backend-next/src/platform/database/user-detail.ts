/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Any } from 'typeorm';
import { MiUser, MiUserProfile, MiUserNotePining, MiUserSecurityKey } from 'backend-upstream/entities';
import { readNotePlan, renderPinnedNotes } from '../../modules/note/public.js';
import { roleAccessFacts } from '../../modules/role/public.js';
import { AuthenticationFailed } from '../../modules/access/public.js';
import { userRelationsFromMaterials } from '../../modules/user-relation/public.js';
import { readNoteAuthors } from './note-authors.js';
import { createUserRelationStore } from './user-relation.js';
import { createUserMemoReader } from './user-memo.js';
import { readUserRoleMaterials, userRoleFacts } from './user-role-facts.js';
import { readMeta } from './meta.js';
import { settleAll } from '../../application/settle-all.js';
import type { EntityManager } from 'typeorm';
import type { ActorEmojiCache } from '../actor-emoji-cache.js';
import type { NoteFacts, NoteFactsReader, NoteViewMaterials } from '../../modules/note/public.js';
import type { MiDetailedUserMaterials } from '../../modules/user-detail/public.js';

export function createDetailedUserStore(manager: EntityManager, options: {
	url: string;
	createdAtFromId(id: string): number;
	newId(now: number): string;
	emojis: Pick<ActorEmojiCache, 'remote'>;
	notes: NoteFactsReader;
	readPage(pageId: string, viewerId: string | null, now: number): Promise<MiDetailedUserMaterials['pinnedPage']>;
	fetchPerson(uri: string): Promise<string | null>;
	resolvePerson(uri: string): Promise<string | null>;
}) {
	const users = manager.getRepository(MiUser);
	const profiles = manager.getRepository(MiUserProfile);
	const relation = createUserRelationStore(manager).reader;
	const memos = createUserMemoReader(manager);
	const keys = manager.getRepository(MiUserSecurityKey);
	const host = new URL(options.url).host;

	async function readPinBatches(ids: string[], viewerId: string | null, now: number): Promise<{ ids: string[]; materials: NoteViewMaterials }[]> {
		let notes: Map<string, NoteFacts>;
		try {
			notes = await readNotePlan(ids, options.notes.readNotes);
		} catch (error) {
			// Separate valid roots can exceed the Note graph budget together.
			// A root that exceeds the budget on its own fails the entire read.
			if (!(error instanceof Error) || error.message !== 'NOTE_READ_BUDGET' || ids.length === 1) {
				throw error;
			}
			const middle = Math.ceil(ids.length / 2);
			const first = await readPinBatches(ids.slice(0, middle), viewerId, now);
			return first.concat(await readPinBatches(ids.slice(middle), viewerId, now));
		}
		return [{ ids, materials: await options.notes.readMaterials(notes, viewerId, now, undefined, ids) }];
	}

	async function readPins(ids: string[], viewerId: string | null, now: number): Promise<MiDetailedUserMaterials['pinnedNotes']> {
		if (ids.length === 0) {
			return [];
		}
		const oldestRecentId = viewerId === null ? '' : options.newId(now - 2000);
		return renderPinnedNotes(await readPinBatches(ids, viewerId, now), viewerId, now, oldestRecentId);
	}

	async function read(users: MiUser[], viewer: MiUser | null, now: number, many: boolean): Promise<MiDetailedUserMaterials[]> {
		if (users.length === 0) {
			return [];
		}
		const ids = users.map(user => user.id);
		const viewerId = viewer?.id ?? null;
		const roleUserIds = [...new Set(viewer ? [...ids, viewer.id] : ids)];
		const otherIds = ids.filter(id => id !== viewerId);
		const [meta, emojiUrls, related, userMemos, roleMaterials, profileRows, pins] = await settleAll([
			readMeta(manager),
			options.emojis.remote(users, host),
			viewerId !== null && otherIds.length > 0 ? relation.read(viewerId, otherIds) : null,
			memos.readMany(viewerId, ids),
			readUserRoleMaterials(manager, roleUserIds),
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
		const instance = { rootUserId: meta.rootUserId, basePolicies: meta.policies };
		const roleFacts = (user: MiUser): MiDetailedUserMaterials['roleFacts'] => ({
			user: userRoleFacts(user, options.createdAtFromId),
			instance,
			roles: roleMaterials.roles,
			assignments: roleMaterials.assignmentsByUser.get(user.id) ?? [],
		});
		const viewerIsModerator = viewer !== null && roleAccessFacts(viewer.id, roleFacts(viewer), now).isModerator;
		const relations = related === null ? null : userRelationsFromMaterials(otherIds, related);
		const selected = viewer && !ids.includes(viewer.id) ? [...users, viewer] : users;
		const mfaUserIds = profileRows.filter(profile => profile.twoFactorEnabled && (viewerIsModerator || profile.userId === viewerId)).map(profile => profile.userId);
		const [lite, keyOwners] = await settleAll([
			readNoteAuthors(manager, ids, viewerId, meta, { ...options, roleMaterials }, now, emojiUrls, true, selected),
			mfaUserIds.length ? keys.createQueryBuilder('securityKey')
				.select('securityKey.userId', 'userId')
				.distinct(true)
				.where({ userId: Any(mfaUserIds) })
				.getRawMany<{ userId: string }>() : [],
		]);
		const usersWithKeys = new Set(keyOwners.map(row => row.userId));

		return settleAll(users.map(async user => {
			const profile = userProfiles.get(user.id);
			if (!profile) {
				throw new Error(`User profile for ${user.id} is missing`);
			}
			const self = user.id === viewerId;
			const aliases = user.alsoKnownAs ?? [];
			const [pinnedNotes, pinnedPage, movedTo, resolvedAliases] = await settleAll([
				readPins(pinsByUser.get(user.id) ?? [], viewerId, now),
				profile.pinnedPageId ? options.readPage(profile.pinnedPageId, viewerId, now) : null,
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
				roleFacts: roleFacts(user),
				relation: self ? undefined : relations?.get(user.id),
				viewerId,
				viewerIsModerator,
				memo: userMemos.get(user.id) ?? null,
				securityKeys: usersWithKeys.has(user.id),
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
			const viewer = viewerId === id ? user : viewerId === null ? null : await users.findOneBy({ id: viewerId });
			if (viewerId !== null && viewer === null) {
				throw new AuthenticationFailed();
			}
			const [materials] = await read([user], viewer, now, false);
			return materials;
		},
		async readMany(ids: readonly string[], viewerId: string | null, now: number) {
			if (ids.length === 0) {
				return [];
			}
			const requested = [...new Set(ids)];
			const userIds = viewerId && !requested.includes(viewerId) ? [...requested, viewerId] : requested;
			const rows = await users.findBy({ id: Any(userIds) });
			const byId = new Map(rows.map(user => [user.id, user]));
			const selected = requested.flatMap(id => {
				const user = byId.get(id);
				return user ? [user] : [];
			});
			const viewer = viewerId === null ? null : byId.get(viewerId) ?? null;
			if (selected.length > 0 && viewerId !== null && viewer === null) {
				throw new AuthenticationFailed();
			}
			return read(selected, viewer, now, true);
		},
	};
}
