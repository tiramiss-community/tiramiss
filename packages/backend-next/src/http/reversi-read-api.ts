/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { ReversiGameMissing } from '../modules/reversi/read.js';
import type { createReversiReader } from '../modules/reversi/read.js';
import type { ApiEndpoint } from './api-endpoint.js';
export function createReversiEndpoints(reader: ReturnType<typeof createReversiReader>): ApiEndpoint[] {
	return [
		{ name: 'reversi/games', access: { requireCredential: false }, handle: (access, input) => reader.list(access, input, Date.now()) },
		{ name: 'reversi/show-game', access: { requireCredential: false }, handle: (_access, input) => reader.show(input, Date.now()),
			errors: error => error instanceof ReversiGameMissing ? { code: error.code, id: error.id, message: error.message } : undefined },
		{ name: 'reversi/verify', access: {}, handle: (_access, input) => reader.verify(input, Date.now()) },
	];
}
