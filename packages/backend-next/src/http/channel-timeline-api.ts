/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiChannelTimelineNotFound } from '../modules/note/channel-timeline.js';
import { compileInput } from '../modules/access/public.js';
import { createApiEndpoints } from './api-endpoint.js';
import type { createChannelTimeline, MiChannelTimelineInput } from '../modules/note/channel-timeline.js';
import type { ApiEndpointsOptions } from './api-endpoint.js';

const id = { type: 'string', format: 'misskey:id' };
const input = compileInput<MiChannelTimelineInput>({
	type: 'object',
	properties: {
		channelId: id,
		limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
		sinceId: id,
		untilId: id,
		sinceDate: { type: 'integer' },
		untilDate: { type: 'integer' },
		allowPartial: { type: 'boolean', default: false },
	},
	required: ['channelId'],
});

export function createChannelTimelineApi(options: Omit<ApiEndpointsOptions, 'endpoints'>, timeline: ReturnType<typeof createChannelTimeline>) {
	return createApiEndpoints({ ...options, endpoints: [{
		name: 'channels/timeline',
		access: {},
		handle: (access, raw) => timeline(input(raw), access.credential?.userId ?? null, Date.now()),
		errors: error => error instanceof MiChannelTimelineNotFound
			? { message: 'No such channel.', code: 'NO_SUCH_CHANNEL', id: '4d0eeeba-a02c-4c3c-9966-ef60d38d2e7f' }
			: undefined,
	}] });
}
