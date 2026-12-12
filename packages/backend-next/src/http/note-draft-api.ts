/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { DraftError } from '../modules/note-draft/public.js';
import type { DraftOperation, DraftErrorReason, createNoteDrafts } from '../modules/note-draft/public.js';
import type { ApiEndpoint } from './api-endpoint.js';
import type { ApiErrorBody } from './api-error.js';

const errors: Record<DraftErrorReason, ApiErrorBody> = {
	missing: { code: 'NO_SUCH_NOTE_DRAFT', id: '49cd6b9d-848e-41ee-b0b9-adaca711a6b1', message: 'No such note draft.' },
	draftLimit: { code: 'TOO_MANY_DRAFTS', id: '9ee33bbe-fde3-4c71-9b51-e50492c6b9c8', message: 'You cannot create drafts any more.' },
	scheduledLimit: { code: 'TOO_MANY_SCHEDULED_NOTES', id: '22ae69eb-09e3-4541-a850-773cfa45e693', message: 'You cannot create scheduled notes any more.' },
	requiresDate: { code: 'SCHEDULED_AT_REQUIRED', id: '15e28a55-e74c-4d65-89b7-8880cdaaa87d', message: 'scheduledAt is required when isActuallyScheduled is true.' },
	pastDate: { code: 'SCHEDULED_AT_MUST_BE_IN_FUTURE', id: 'e4bed6c9-017e-4934-aed0-01c22cc60ec1', message: 'scheduledAt must be in the future.' },
	expiredPoll: { code: 'CANNOT_CREATE_ALREADY_EXPIRED_POLL', id: '04da457d-b083-4055-9082-955525eda5a5', message: 'Poll is already expired.' },
	file: { code: 'NO_SUCH_FILE', id: 'b6992544-63e7-67f0-fa7f-32444b1b5306', message: 'Some files are not found.' },
	renote: { code: 'NO_SUCH_RENOTE_TARGET', id: 'b5c90186-4ab0-49c8-9bba-a1f76c282ba4', message: 'No such renote target.' },
	pureRenote: { code: 'CANNOT_RENOTE_TO_A_PURE_RENOTE', id: 'fd4cc33e-2a37-48dd-99cc-9b806eb2031a', message: 'You can not Renote a pure Renote.' },
	blocked: { code: 'YOU_HAVE_BEEN_BLOCKED', id: 'b390d7e1-8a5e-46ed-b625-06271cafd3d3', message: 'You have been blocked by this user.' },
	renoteVisibility: { code: 'CANNOT_RENOTE_DUE_TO_VISIBILITY', id: 'be9529e9-fe72-4de0-ae43-0b363c4938af', message: 'You can not Renote due to target visibility.' },
	channel: { code: 'NO_SUCH_CHANNEL', id: 'b1653923-5453-4edc-b786-7c4f39bb0bbb', message: 'No such channel.' },
	externalRenote: { code: 'CANNOT_RENOTE_TO_EXTERNAL', id: 'ed1952ac-2d26-4957-8b30-2deda76bedf7', message: 'Cannot Renote to External.' },
	reply: { code: 'NO_SUCH_REPLY_TARGET', id: '749ee0f6-d3da-459a-bf02-282e2da4292c', message: 'No such reply target.' },
	pureReply: { code: 'CANNOT_REPLY_TO_A_PURE_RENOTE', id: '3ac74a84-8fd5-4bb0-870f-01804f82ce15', message: 'You can not reply to a pure Renote.' },
	invisibleReply: { code: 'CANNOT_REPLY_TO_AN_INVISIBLE_NOTE', id: 'b98980fa-3780-406c-a935-b6d0eeee10d1', message: 'You cannot reply to an invisible Note.' },
	specifiedReply: { code: 'CANNOT_REPLY_TO_SPECIFIED_VISIBILITY_NOTE_WITH_EXTENDED_VISIBILITY', id: 'ed940410-535c-4d5e-bfa3-af798671e93c', message: 'You cannot reply to a specified visibility note with extended visibility.' },
	moved: { code: 'YOUR_ACCOUNT_MOVED', id: '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31', message: 'You have moved your account.', kind: 'permission' },
	rateLimit: { code: 'RATE_LIMIT_EXCEEDED', id: 'd5826d14-3982-4d2e-8011-b9e9f02499ef', message: 'Rate limit exceeded. Please try again later.', status: 429 },
};

const updateErrors: Partial<Record<DraftErrorReason, Partial<ApiErrorBody>>> = {
	scheduledLimit: { id: '02f5df79-08ae-4a33-8524-f1503c8f6212' },
	requiresDate: { id: 'fe9737d5-cc41-498c-af9d-149207307530' },
	pastDate: { id: 'ed1a6673-d0d1-4364-aaae-9bf3f139cbc5' },
	renote: { code: 'NO_SUCH_RENOTE', id: '64929870-2540-4d11-af41-3b484d78c956', message: 'No such renote.' },
	pureRenote: { code: 'CANNOT_RENOTE', id: '76cc5583-5a14-4ad3-8717-0298507e32db', message: 'Cannot renote.' },
	reply: { code: 'NO_SUCH_REPLY', id: 'c4721841-22fc-4bb7-ad3d-897ef1d375b5', message: 'No such reply.' },
	specifiedReply: { code: 'CANNOT_REPLY_TO_SPECIFIED_NOTE_WITH_EXTENDED_VISIBILITY' },
};

const operations: readonly DraftOperation[] = ['create', 'update', 'delete', 'count', 'list'];

export function createNoteDraftEndpoints(
	application: ReturnType<typeof createNoteDrafts>,
	limitGuest: (operation: 'create' | 'update', ip: string | undefined) => Promise<void>,
): ApiEndpoint[] {
	return operations.map(operation => ({
		name: `notes/drafts/${operation}`,
		access: { requireCredential: true, kind: operation === 'count' || operation === 'list' ? 'read:account' : 'write:account' },
		limitGuest: operation === 'create' || operation === 'update' ? ip => limitGuest(operation, ip) : undefined,
		handle: application[operation],
		errors: error => error instanceof DraftError ? {
			...errors[error.reason],
			...(operation === 'update' ? updateErrors[error.reason] : {}),
			info: error.info,
		} : undefined,
	}));
}
