/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createPushRegistration, type PushSubscription } from '../../../src/modules/push-registration/public.js';
import { createAccessRequest, InputInvalid } from '../../../src/modules/access/public.js';
import corpus from '../../../../../docs/superpowers/compatibility/push-registration/corpus.json' with { type: 'json' };
import observations from '../../../../../docs/superpowers/compatibility/push-registration/observations.json' with { type: 'json' };

for (const item of corpus.cases) {
	test(`source callback comparison: ${item.id}`, async () => {
		let rows: PushSubscription[] = structuredClone(item.rows);
		const refreshes: string[] = [];
		const matches = (row: PushSubscription, where: Partial<PushSubscription>) => Object.entries(where).every(([key, value]) => row[key as keyof PushSubscription] === value);
		const application = createPushRegistration({
			readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false }),
			find: async where => rows.find(row => matches(row, where)) ?? null,
			findAll: async where => rows.filter(row => matches(row, where)),
			insert: async row => {
				rows.push(row);
			},
			update: async (id, sendReadMessage) => {
				rows = rows.map(row => row.id === id ? { ...row, sendReadMessage } : row);
			},
			remove: async ids => {
				rows = rows.filter(row => !ids.includes(row.id));
			},
			newId: () => corpus.newId, publicKey: async () => corpus.publicKey,
			refresh: userId => {
				refreshes.push(userId);
			}, limit: async () => { },
		});
		const source = observations.cases.find(row => row.id === item.id)!;
		const access = createAccessRequest({ requireCredential: item.operation !== 'unregister' }, item.actor ? { userId: item.actor, native: true } : null);
		let result: unknown, error: { code: string; id?: string } | undefined;
		try {
			result = await application[item.operation as keyof typeof application](access, structuredClone(item.input));
		} catch(caught) {
			const failure = caught as { code?: string; id?: string; name: string };
			if (caught instanceof InputInvalid) {
				error = { code: 'INVALID_PARAM' };
			} else if (failure.code) {
				error = { code: failure.code, ...(failure.id ? { id: failure.id } : {}) };
			} else {
				throw caught;
			}
		}
		expect(error).toEqual(source.error);
		if (!error) {
			expect(result ?? null).toEqual(source.result);
		}
		expect(rows).toEqual(source.rows);
		expect(refreshes).toEqual(source.refreshes);
	});
}
