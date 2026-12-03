/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { RegistryKeyMissing, registryOperations } from '../modules/registry/public.js';
import type { createRegistry } from '../modules/registry/public.js';
import type { ApiEndpoint } from './api-endpoint.js';

export function createRegistryEndpoints(application: ReturnType<typeof createRegistry>): ApiEndpoint[] {
	return registryOperations.map(operation => ({
		name: `i/registry/${operation}`,
		access: operation === 'scopes-with-domain' ? { requireCredential: true, secure: true } : { requireCredential: true, kind: operation === 'set' || operation === 'remove' ? 'write:account' : 'read:account' },
		handle: (access, input) => application.execute(operation, access, input),
		errors: error => error instanceof RegistryKeyMissing ? { message: error.message, code: error.code, id: error.id } : undefined,
	}));
}
