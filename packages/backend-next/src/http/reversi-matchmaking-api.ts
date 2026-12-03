/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { ReversiTargetError } from '../modules/reversi/matchmaking.js';
import type { createReversiMatchmaking } from '../modules/reversi/matchmaking.js';
import type { ApiEndpoint } from './api-endpoint.js';
export function createReversiMatchmakingEndpoints(usecase: ReturnType<typeof createReversiMatchmaking>): ApiEndpoint[] {
	return [
		{
			name: 'reversi/match', access: { requireCredential: true, kind: 'write:account' },
			handle: (access, input) => usecase.match(access, input, Date.now(), Math.random()),
			errors: error => error instanceof ReversiTargetError ? { code: error.code, id: error.id, message: error.message } : undefined
		},
		{ name: 'reversi/cancel-match', access: { requireCredential: true, kind: 'write:account' }, handle: (access, input) => usecase.cancel(access, input, Date.now()) },
		{ name: 'reversi/invitations', access: { requireCredential: true, kind: 'read:account' }, handle: (access, input) => usecase.invitations(access, input, Date.now()) },
	];
}
