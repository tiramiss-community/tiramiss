/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import type { createNoteStateRead } from '../modules/note-state-read/public.js';
import type { ApiEndpoint } from './api-endpoint.js';

export function createNoteStateReadEndpoints(application: ReturnType<typeof createNoteStateRead>): ApiEndpoint[] {
	return [
		{ name: 'notes/state', access: { requireCredential: true, kind: 'read:account' }, handle: application.state },
		{ name: 'notes/show-partial-bulk', access: { requireCredential: false }, handle: application.bulk },
	];
}
