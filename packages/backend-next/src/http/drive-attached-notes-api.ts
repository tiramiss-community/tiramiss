/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { DriveFileError } from '../modules/drive/files.js';
import type { createAttachedNotes } from '../modules/drive/attached-notes.js';
import type { ApiEndpoint } from './api-endpoint.js';

export function createAttachedNotesEndpoint(application: ReturnType<typeof createAttachedNotes>): ApiEndpoint {
	return {
		name: 'drive/files/attached-notes',
		access: { requireCredential: true, kind: 'read:drive' },
		handle: (access, input) => application.attachedNotes(access, input, Date.now()),
		errors: error => error instanceof DriveFileError ? { message: error.message, code: error.code, id: error.id } : undefined,
	};
}
