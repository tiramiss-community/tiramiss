/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { compileInput } from '../access/public.js';
import { parseAcct } from '../federation/public.js';
import type { AccessRequest } from '../access/public.js';
import type { MiDetailedUserReader } from '../user-detail/public.js';

interface PinnedUsersPorts {
	readAccounts(): Promise<readonly string[]>;
	findUserIds(accounts: readonly { usernameLower: string; host: string | null }[]): Promise<(string | null)[]>;
	users: Pick<MiDetailedUserReader, 'readMany'>;
}

const listInput = compileInput({ type: 'object', properties: {}, required: [] });

export function createPinnedUsers(ports: PinnedUsersPorts) {
	return {
		async list(access: AccessRequest, raw: unknown, now: number) {
			listInput(raw);
			const accounts = (await ports.readAccounts()).map(parseAcct);
			const userIds = await ports.findUserIds(accounts.map(({ username, host }) => ({ usernameLower: username.toLowerCase(), host })));
			const ids = userIds.filter(id => id !== null);
			const users = await ports.users.readMany(ids, access.credential?.userId ?? null, now);
			// The shared reader batches by user ID; each matching entry in the setting still produces a row.
			const byId = new Map(users.map(user => [user.id, user]));
			return ids.flatMap(id => {
				const user = byId.get(id);
				return user ? [user] : [];
			});
		},
	};
}
