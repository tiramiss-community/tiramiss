/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { evaluatePolicies, selectApplicableRoles, userRoleMaterials } from '../role/public.js';
import type { JsonObject } from '../note/public.js';
import type { RoleAuthorizationFacts, RoleDefinition } from '../role/public.js';
import type { userRelationsFromMaterials } from '../user-relation/public.js';

type Visibility = 'public' | 'followers' | 'private';
type Relation = ReturnType<typeof userRelationsFromMaterials> extends Map<string, infer T> ? T : never;

export interface MiDetailedUserMaterials {
	lite: JsonObject;
	user: {
		uri: string | null;
		updatedAt: Date | null;
		lastFetchedAt: Date | null;
		bannerId: string | null;
		bannerUrl: string | null;
		bannerBlurhash: string | null;
		chatScope: string;
	};
	profile: {
		url: string | null;
		description: string | null;
		location: string | null;
		birthday: string | null;
		lang: string | null;
		fields: { name: string; value: string }[];
		verifiedLinks: string[];
		pinnedPageId: string | null;
		publicReactions: boolean;
		followersVisibility: Visibility;
		followingVisibility: Visibility;
		followedMessage: string | null;
		moderationNote: string | null;
		twoFactorEnabled: boolean;
		usePasswordLessLogin: boolean;
	};
	roleFacts: RoleAuthorizationFacts & { roles: readonly RoleDefinition[] };
	relation: Relation | undefined;
	viewerId: string | null;
	viewerIsModerator: boolean;
	memo: string | null;
	securityKeys: boolean;
	pinnedNotes: { id: string; view: JsonObject }[];
	pinnedPage: JsonObject | null;
	movedTo: string | null;
	alsoKnownAs: string[] | null;
}

export function renderDetailedUser(materials: MiDetailedUserMaterials, now: number) {
	const { user, profile, roleFacts, relation, viewerIsModerator, viewerId } = materials;
	const facts = roleFacts.user;
	const self = facts.userId === viewerId;
	const showCount = (visibility: Visibility, value: number) =>
		visibility === 'public' || self || viewerIsModerator || (visibility === 'followers' && relation?.isFollowing) ? value : 0;
	const roles = selectApplicableRoles(roleFacts.roles, roleFacts.assignments, facts, now);
	const policies = evaluatePolicies({ userId: facts.userId, roles, basePolicies: roleFacts.instance.basePolicies, uploadLimitBytes: 0 });

	return {
		...materials.lite,
		id: facts.userId,
		url: profile.url,
		uri: user.uri,
		movedTo: materials.movedTo,
		alsoKnownAs: materials.alsoKnownAs,
		createdAt: new Date(facts.createdAtMs).toISOString(),
		updatedAt: user.updatedAt?.toISOString() ?? null,
		lastFetchedAt: user.lastFetchedAt?.toISOString() ?? null,
		bannerUrl: user.bannerId === null ? null : user.bannerUrl,
		bannerBlurhash: user.bannerId === null ? null : user.bannerBlurhash,
		isLocked: facts.isLocked,
		isSilenced: !policies.canPublicNote,
		isSuspended: facts.isSuspended,
		description: profile.description,
		location: profile.location,
		birthday: profile.birthday,
		lang: profile.lang,
		fields: profile.fields,
		verifiedLinks: profile.verifiedLinks,
		followersCount: showCount(profile.followersVisibility, facts.followersCount),
		followingCount: showCount(profile.followingVisibility, facts.followingCount),
		notesCount: facts.notesCount,
		pinnedNoteIds: materials.pinnedNotes.map(note => note.id),
		pinnedNotes: materials.pinnedNotes.map(note => note.view),
		pinnedPageId: profile.pinnedPageId,
		pinnedPage: materials.pinnedPage,
		publicReactions: facts.host === null && profile.publicReactions,
		followersVisibility: profile.followersVisibility,
		followingVisibility: profile.followingVisibility,
		chatScope: user.chatScope,
		canChat: policies.chatAvailability === 'available',
		roles: userRoleMaterials(roleFacts.roles, roleFacts.assignments, facts, now),
		memo: materials.memo,
		...(viewerIsModerator ? { moderationNote: profile.moderationNote ?? '' } : {}),
		...(self || viewerIsModerator ? {
			twoFactorEnabled: profile.twoFactorEnabled,
			usePasswordLessLogin: profile.usePasswordLessLogin,
			securityKeys: profile.twoFactorEnabled && materials.securityKeys,
		} : {}),
		...(relation ? {
			isFollowing: relation.isFollowing,
			isFollowed: relation.isFollowed,
			hasPendingFollowRequestFromYou: relation.hasPendingFollowRequestFromYou,
			hasPendingFollowRequestToYou: relation.hasPendingFollowRequestToYou,
			isBlocking: relation.isBlocking,
			isBlocked: relation.isBlocked,
			isMuted: relation.isMuted,
			isRenoteMuted: relation.isRenoteMuted,
			notify: relation.following?.notify ?? 'none',
			withReplies: relation.following?.withReplies ?? false,
			...(relation.isFollowing ? { followedMessage: profile.followedMessage } : {}),
		} : {}),
	};
}

export interface MiDetailedUserReader {
	readOne(userId: string, viewerId: string | null, now: number): Promise<MiDetailedUser>;
	readMany(userIds: readonly string[], viewerId: string | null, now: number): Promise<MiDetailedUser[]>;
}
export type MiDetailedUser = ReturnType<typeof renderDetailedUser>;
