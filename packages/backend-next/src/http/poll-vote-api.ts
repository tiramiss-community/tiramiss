/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { PollVoteError } from '../modules/note/public.js';
import type { ApiEndpoint } from './api-endpoint.js';
import type { createPollVote } from '../modules/note/public.js';

export function createPollVoteEndpoint(vote: ReturnType<typeof createPollVote>): ApiEndpoint {
	return {
		name: 'notes/polls/vote',
		access: { requireCredential: true, kind: 'write:votes' },
		handle: (access, input) => vote(access, input, Date.now),
		errors: error => error instanceof PollVoteError ? { ...error.definition, code: error.code } : undefined,
	};
}
