/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { compileInput } from '../access/public.js';
import type { PaginationInput } from '../shared/pagination.js';
import type { DraftContents } from './public.js';

interface DraftInput extends Partial<Omit<DraftContents, 'scheduledAt' | 'hasPoll' | 'pollChoices' | 'pollMultiple' | 'pollExpiresAt' | 'pollExpiredAfter'>> {
	scheduledAt?: number | null;
	poll?: { choices: string[]; multiple?: boolean; expiresAt?: number | null; expiredAfter?: number | null } | null;
}

const id = { type: 'string', format: 'misskey:id' };
const properties = {
	visibility: { type: 'string', enum: ['public', 'home', 'followers', 'specified'] },
	visibleUserIds: { type: 'array', uniqueItems: true, items: id },
	cw: { type: 'string', nullable: true, minLength: 1, maxLength: 100 },
	hashtag: { type: 'string', nullable: true, maxLength: 200 },
	localOnly: { type: 'boolean' },
	reactionAcceptance: { type: 'string', nullable: true, enum: [null, 'likeOnly', 'likeOnlyForRemote', 'nonSensitiveOnly', 'nonSensitiveOnlyForLocalLikeOnlyForRemote'] },
	replyId: { ...id, nullable: true },
	renoteId: { ...id, nullable: true },
	channelId: { ...id, nullable: true },
	text: { type: 'string', nullable: true, minLength: 0, maxLength: 3000 },
	fileIds: { type: 'array', uniqueItems: true, minItems: 0, maxItems: 16, items: id },
	poll: {
		type: 'object',
		nullable: true,
		properties: {
			choices: { type: 'array', uniqueItems: true, minItems: 0, maxItems: 10, items: { type: 'string', minLength: 1, maxLength: 50 } },
			multiple: { type: 'boolean' },
			expiresAt: { type: 'integer', nullable: true },
			expiredAfter: { type: 'integer', nullable: true, minimum: 1 },
		},
		required: ['choices'],
	},
	scheduledAt: { type: 'integer', nullable: true },
	isActuallyScheduled: { type: 'boolean' },
};

const createInput = compileInput<DraftInput & Pick<DraftContents, 'visibility' | 'localOnly' | 'reactionAcceptance' | 'isActuallyScheduled'>>({
	type: 'object',
	properties: {
		...properties,
		visibility: { ...properties.visibility, default: 'public' },
		localOnly: { ...properties.localOnly, default: false },
		reactionAcceptance: { ...properties.reactionAcceptance, default: null },
		isActuallyScheduled: { ...properties.isActuallyScheduled, default: false },
	},
});
const updateInput = compileInput<DraftInput & { draftId: string }>({ type: 'object', properties: { draftId: id, ...properties }, required: ['draftId'] });
export const draftIdInput = compileInput<{ draftId: string }>({ type: 'object', properties: { draftId: id }, required: ['draftId'] });
export const countInput = compileInput<Record<string, unknown>>({ type: 'object' });

export const listInput = compileInput<PaginationInput & { limit: number; scheduled?: boolean | null }>({
	type: 'object',
	properties: {
		limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 },
		sinceId: id,
		untilId: id,
		sinceDate: { type: 'integer' },
		untilDate: { type: 'integer' },
		scheduled: { type: 'boolean', nullable: true },
	},
});

export function parseCreateDraft(raw: unknown): DraftContents {
	const ps = createInput(raw);
	return {
		fileIds: ps.fileIds ?? [],
		pollChoices: ps.poll?.choices ?? [],
		pollMultiple: ps.poll?.multiple ?? false,
		pollExpiresAt: ps.poll?.expiresAt ? new Date(ps.poll.expiresAt) : null,
		pollExpiredAfter: ps.poll?.expiredAfter ?? null,
		hasPoll: ps.poll != null,
		text: ps.text ?? null,
		replyId: ps.replyId ?? null,
		renoteId: ps.renoteId ?? null,
		cw: ps.cw ?? null,
		hashtag: ps.hashtag ?? null,
		localOnly: ps.localOnly,
		reactionAcceptance: ps.reactionAcceptance,
		visibility: ps.visibility,
		visibleUserIds: ps.visibleUserIds ?? [],
		channelId: ps.channelId ?? null,
		scheduledAt: ps.scheduledAt ? new Date(ps.scheduledAt) : null,
		isActuallyScheduled: ps.isActuallyScheduled,
	};
}

export function parseUpdateDraft(raw: unknown): { draftId: string; patch: Partial<DraftContents> } {
	const ps = updateInput(raw);
	// The pinned API clears both timestamps on omission, and leaves the poll presence flag as saved.
	return {
		draftId: ps.draftId,
		patch: {
			fileIds: ps.fileIds,
			pollChoices: ps.poll?.choices,
			pollMultiple: ps.poll?.multiple,
			pollExpiresAt: ps.poll?.expiresAt ? new Date(ps.poll.expiresAt) : null,
			pollExpiredAfter: ps.poll?.expiredAfter,
			text: ps.text,
			replyId: ps.replyId,
			renoteId: ps.renoteId,
			cw: ps.cw,
			hashtag: ps.hashtag,
			localOnly: ps.localOnly,
			reactionAcceptance: ps.reactionAcceptance,
			visibility: ps.visibility,
			visibleUserIds: ps.visibleUserIds,
			channelId: ps.channelId,
			scheduledAt: ps.scheduledAt ? new Date(ps.scheduledAt) : null,
			isActuallyScheduled: ps.isActuallyScheduled,
		},
	};
}
