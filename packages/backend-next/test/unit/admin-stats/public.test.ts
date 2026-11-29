/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createAdminStats } from '../../../src/modules/admin-stats/public.js';
import { createAccessRequest } from '../../../src/modules/access/public.js';

const administrator = { isSuspended: false, isAdministrator: true, isModerator: true };
const access = () => createAccessRequest({ requireCredential: true, requireAdmin: true }, { userId: 'admin', native: true });

test('table counts preserve upstream estimates and relation sizes are bytes', async () => {
	const stats = createAdminStats({ authorizationFacts: async () => administrator, indexes: async () => [], tables: async () => [{ table: 'note', count: '-1', size: '32768' }], serverInfo: async () => ({}) });
	expect(await stats.tables(access(), {})).toEqual({ note: { count: -1, size: 32768 } });
});

test('empty catalogues preserve array and object result shapes', async () => {
	const stats = createAdminStats({ authorizationFacts: async () => administrator, indexes: async () => [], tables: async () => [], serverInfo: async () => ({}) });
	expect(await stats.indexes(access(), {})).toEqual([]);
	expect(await stats.tables(access(), {})).toEqual({});
});
