/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';

export interface AdminStatsPorts {
	authorizationFacts(userId: string): Promise<AccessFacts>;
	indexes(): Promise<ReadonlyArray<Record<string, unknown>>>;
	tables(): Promise<ReadonlyArray<{ table: string; count: string; size: string }>>;
	serverInfo(): Promise<unknown>;
}

const readInput = compileInput({ type: 'object', properties: {}, required: [] });

export function createAdminStats(ports: AdminStatsPorts) {
	async function authorize(access: AccessRequest, input: unknown) {
		const actor = requireCredential(access.credential);
		access.authorizeFacts(await ports.authorizationFacts(actor.userId));
		readInput(input);
	}

	return {
		async indexes(access: AccessRequest, input: unknown) {
			await authorize(access, input);
			return ports.indexes();
		},
		async tables(access: AccessRequest, input: unknown) {
			await authorize(access, input);
			const result: Record<string, { count: number; size: number }> = {};
			for (const row of await ports.tables()) {
				result[row.table] = { count: parseInt(row.count, 10), size: parseInt(row.size, 10) };
			}
			return result;
		},
		async serverInfo(access: AccessRequest, input: unknown) {
			await authorize(access, input);
			return ports.serverInfo();
		},
	};
}
