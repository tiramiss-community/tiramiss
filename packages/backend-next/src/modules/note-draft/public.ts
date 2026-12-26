/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { requireCredential } from '../access/public.js';
import { planPagination } from '../shared/pagination.js';
import { countInput, draftIdInput, listInput, parseCreateDraft, parseUpdateDraft } from './input.js';
import { validateDraft } from './validate.js';
import { DraftError } from './errors.js';
import type { AccessRequest } from '../access/public.js';
import type { JsonObject, NoteFacts } from '../note/public.js';
import type { PaginationPlan } from '../shared/pagination.js';
import type { RolePolicies } from '../role/public.js';

export { DraftError } from './errors.js';
export { renderDraft } from './render.js';
export type { DraftErrorReason } from './errors.js';

export interface DraftContents {
	replyId: string | null;
	renoteId: string | null;
	text: string | null;
	cw: string | null;
	localOnly: boolean;
	reactionAcceptance: 'likeOnly' | 'likeOnlyForRemote' | 'nonSensitiveOnly' | 'nonSensitiveOnlyForLocalLikeOnlyForRemote' | null;
	visibility: NoteFacts['visibility'];
	fileIds: string[];
	visibleUserIds: string[];
	hashtag: string | null;
	channelId: string | null;
	hasPoll: boolean;
	pollChoices: string[];
	pollMultiple: boolean;
	pollExpiresAt: Date | null;
	pollExpiredAfter: number | null;
	scheduledAt: Date | null;
	isActuallyScheduled: boolean;
}

export interface Draft extends DraftContents {
	id: string;
	userId: string;
}

export type DraftOperation = 'create' | 'update' | 'delete' | 'count' | 'list';
export interface DraftValidationPorts {
	now(): number;
	readVisibleUsers(ids: string[]): Promise<unknown>;
	countOwnedFiles(userId: string, ids: string[]): Promise<number>;
	readNote(id: string): Promise<Pick<NoteFacts, 'userId' | 'userHost' | 'visibility' | 'visibleUserIds' | 'replyUserId' | 'mentions' | 'renoteId' | 'text' | 'cw' | 'replyId' | 'fileIds' | 'hasPoll' | 'channelId'> | null>;
	isBlocking(blockerId: string, blockeeId: string): Promise<boolean>;
	isFollowing(followerId: string, followeeId: string): Promise<boolean>;
	readChannel(id: string, includeArchived: boolean): Promise<{ allowRenoteToExternal: boolean } | null>;
}

interface DraftPorts extends DraftValidationPorts {
	readActor(id: string): Promise<{ isSuspended: boolean; movedToUri: string | null }>;
	readPolicies(id: string, now: number): Promise<Pick<RolePolicies, 'rateLimitFactor' | 'noteDraftLimit' | 'scheduledNoteLimit'>>;
	limit(operation: 'create' | 'update', userId: string): Promise<void>;
	newId(now: number): string;
	count(userId: string, scheduledOnly?: boolean): Promise<number>;
	readPage(userId: string, page: PaginationPlan, limit: number, scheduled?: boolean | null): Promise<Draft[]>;
	find(userId: string, id: string): Promise<Draft | null>;
	insert(draft: Draft): Promise<Draft>;
	update(userId: string, id: string, patch: Partial<DraftContents>): Promise<Draft | null>;
	remove(userId: string, id: string): Promise<void>;
	render(drafts: readonly Draft[], now: number): Promise<JsonObject[]>;
	startScheduling(operation: 'create' | 'update' | 'delete', draft: Draft): void;
}

export function createNoteDrafts(ports: DraftPorts) {
	async function authorize(operation: DraftOperation, access: AccessRequest) {
		const { userId } = requireCredential(access.credential);
		const actor = await ports.readActor(userId);
		if (operation === 'create' || operation === 'update') {
			await ports.limit(operation, userId);
		}
		// The upstream moved check follows suspension and precedes the token scope check.
		if (!actor.isSuspended && actor.movedToUri) {
			throw new DraftError('moved');
		}
		access.authorizeFacts({ isSuspended: actor.isSuspended, isModerator: false, isAdministrator: false });
		return userId;
	}

	async function findOwned(userId: string, id: string): Promise<Draft> {
		const draft = await ports.find(userId, id);
		if (!draft) {
			throw new DraftError('missing');
		}
		return draft;
	}

	return {
		async create(access: AccessRequest, raw: unknown) {
			const userId = await authorize('create', access);
			const data = parseCreateDraft(raw);
			const policies = await ports.readPolicies(userId, ports.now());
			if (await ports.count(userId) >= policies.noteDraftLimit) {
				throw new DraftError('draftLimit');
			}
			if (data.isActuallyScheduled && await ports.count(userId, true) >= policies.scheduledNoteLimit) {
				throw new DraftError('scheduledLimit');
			}
			await validateDraft(ports, userId, data);
			const draft = await ports.insert({ ...data, id: ports.newId(ports.now()), userId });
			if (draft.isActuallyScheduled && draft.scheduledAt !== null) {
				ports.startScheduling('create', draft);
			}
			const [createdDraft] = await ports.render([draft], ports.now());
			return { createdDraft };
		},
		async update(access: AccessRequest, raw: unknown) {
			const userId = await authorize('update', access);
			const { draftId, patch } = parseUpdateDraft(raw);
			const draft = await findOwned(userId, draftId);
			const policies = await ports.readPolicies(userId, ports.now());
			if (!draft.isActuallyScheduled && patch.isActuallyScheduled && await ports.count(userId, true) >= policies.scheduledNoteLimit) {
				throw new DraftError('scheduledLimit');
			}
			await validateDraft(ports, userId, patch);
			const updated = await ports.update(userId, draftId, patch);
			if (!updated) {
				throw new DraftError('missing');
			}
			ports.startScheduling('update', updated);
			const [updatedDraft] = await ports.render([updated], ports.now());
			return { updatedDraft };
		},
		async delete(access: AccessRequest, raw: unknown): Promise<void> {
			const userId = await authorize('delete', access);
			const { draftId } = draftIdInput(raw);
			const draft = await findOwned(userId, draftId);
			await ports.remove(userId, draft.id);
			ports.startScheduling('delete', draft);
		},
		async list(access: AccessRequest, raw: unknown): Promise<JsonObject[]> {
			const userId = await authorize('list', access);
			const input = listInput(raw);
			const page = planPagination(input, ports.newId);
			const drafts = await ports.readPage(userId, page, input.limit, input.scheduled);
			return drafts.length ? ports.render(drafts, ports.now()) : [];
		},
		async count(access: AccessRequest, raw: unknown): Promise<number> {
			const userId = await authorize('count', access);
			countInput(raw);
			return ports.count(userId);
		},
	};
}
