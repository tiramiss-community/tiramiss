/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createApiEndpoints } from './api-endpoint.js';
import { compileInput } from '../modules/access/public.js';
import type { createPublicStatus } from '../modules/public-status/public.js';
import type { ApiEndpointsOptions } from './api-endpoint.js';

const input = compileInput({ type: 'object', properties: {}, required: [] });

export function createPublicStatusApi(application: ReturnType<typeof createPublicStatus>, options: Omit<ApiEndpointsOptions, 'endpoints'>) {
	return createApiEndpoints({ ...options, endpoints: [
		{ name: 'ping', access: {}, handle: async (_access, value) => {
			input(value);
			return application.ping();
		} },
		{ name: 'server-info', access: {}, allowGet: true, cacheSec: 60, handle: async (_access, value) => {
			input(value);
			return application.serverInfo();
		} },
		{ name: 'get-online-users-count', access: {}, allowGet: true, cacheSec: 60, handle: async (_access, value) => {
			input(value);
			return application.onlineUsers();
		} },
	] });
}
