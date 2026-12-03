/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { ExternalResourceError } from '../modules/external-resources/public.js';
import type { createExternalResources } from '../modules/external-resources/public.js';
import type { ApiEndpoint } from './api-endpoint.js';
import type { ApiErrorBody } from './api-error.js';

const errors: Record<ExternalResourceError['code'], ApiErrorBody> = {
	INVALID_URL: { message: 'Invalid URL.', code: 'INVALID_URL', id: '89b7ee05-ccfc-4bdd-9b13-61172fd1e06c', status: 400 },
	FETCH_RSS_FAILED: { message: 'Failed to fetch RSS.', code: 'FETCH_RSS_FAILED', id: '8db5d3d8-31d7-452f-b0cc-ca3b8925de12', kind: 'server', status: 422 },
	FETCH_RSS_UNAVAILABLE: { message: 'RSS fetching is temporarily unavailable.', code: 'FETCH_RSS_UNAVAILABLE', id: '91e6ff44-c63f-4725-9ad0-b7a40d7f7655', kind: 'server', status: 503 },
	EXT_RESOURCE_RETURNED_INVALID_SCHEMA: { message: 'External resource returned invalid schema.', code: 'EXT_RESOURCE_RETURNED_INVALID_SCHEMA', id: 'bb774091-7a15-4a70-9dc5-6ac8cf125856' },
	EXT_RESOURCE_HASH_DIDNT_MATCH: { message: 'Hash did not match.', code: 'EXT_RESOURCE_HASH_DIDNT_MATCH', id: '693ba8ba-b486-40df-a174-72f8279b56a4' },
};
export function createExternalResourceEndpoints(application: ReturnType<typeof createExternalResources>, limitGuest?: ApiEndpoint['limitGuest']): ApiEndpoint[] {
	const mapError = (error: unknown) => error instanceof ExternalResourceError ? errors[error.code] : undefined;
	return [
		{ name: 'fetch-external-resources', access: { requireCredential: true, secure: true }, handle: application.fetchResource, errors: mapError },
		{ name: 'fetch-rss', access: {}, allowGet: true, cacheSec: 180, limitGuest, handle: application.fetchRss, errors: mapError },
	];
}
