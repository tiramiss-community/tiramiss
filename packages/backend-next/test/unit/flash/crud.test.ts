/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFileSync } from 'node:child_process';
import { expect, test } from 'vitest';
import { createFlash, type FlashRow } from '../../../src/modules/flash/public.js';
import { createAccessRequest, InputInvalid } from '../../../src/modules/access/public.js';
import corpus from '../../../../../docs/superpowers/compatibility/flash/corpus.json' with { type: 'json' };
import observations from '../../../../../docs/superpowers/compatibility/flash/observations.json' with { type: 'json' };

test('literal pinned endpoint and packer observations reproduce without changes', () => {
	execFileSync(process.execPath, ['docs/superpowers/compatibility/flash/source-probe.mjs', '--check'], { cwd: new URL('../../../../../', import.meta.url), stdio: 'pipe' });
});
for (const item of corpus.cases) {
	test(`matches pinned source state and result: ${item.id}`, async () => {
		const sample = item as typeof item & { actor?: string | null; fail?: string; liked?: boolean };
		let rows: FlashRow[] = [{ ...corpus.row, visibility: 'private', updatedAt: new Date(corpus.row.updatedAt) }];
		const audits: unknown[] = [];
		const fail = (name: string) => {
			if (sample.fail === name) {
				throw Error(`${name} unavailable`);
			}
		};
		const app = createFlash({
			newId: () => corpus.newId, createdAtFromId: () => Date.parse(corpus.createdAt),
			readActor: async () => ({ isSuspended: false, isModerator: sample.actor === 'moderator', isAdministrator: false, movedToUri: null, rateLimitFactor: 1 }),
			limit: async () => {},
			find: async id => {
				fail('find'); return rows.find(row => row.id === id) ?? null;
			},
			insert: async row => {
				fail('insert'); const saved = { ...row, likedCount: 0 }; rows.push(saved); return saved;
			},
			update: async (id, change) => {
				fail('update'); rows = rows.map(row => row.id === id ? { ...row, ...change } : row);
			},
			delete: async id => {
				fail('delete'); rows = rows.filter(row => row.id !== id);
			},
			load: async (_row, viewerId) => {
				fail('user'); if (viewerId) {
					fail('like');
				} return { user: { id: _row.userId, viewerId }, ...(viewerId ? { isLiked: sample.liked ?? false } : {}) };
			},
			ownerUsername: async () => {
				fail('owner'); return 'alice';
			},
			audit: entry => {
				if (sample.fail !== 'audit') {
					const { occurredAtMs: _, ...record } = entry; audits.push(record);
				}
			},
		});
		const actorId = sample.actor === undefined ? 'alice' : sample.actor;
		const access = createAccessRequest(item.operation === 'show' ? { requireCredential: false } : { requireCredential: true, kind: 'write:flash' }, actorId ? { userId: actorId, native: true } : null);
		let result: unknown, error: unknown;
		try {
			result = await app[item.operation as 'create' | 'show' | 'update' | 'delete'](access, structuredClone(item.input), Date.parse(corpus.time));
		} catch (caught) {
			const e = caught as Error & { code?: string; id?: string }; error = caught instanceof InputInvalid ? { code: 'INVALID_PARAM' } : e.code ? { code: e.code, id: e.id } : { message: e.message };
		}
		const actual = JSON.parse(JSON.stringify({ id: item.id, ...(error ? { error } : {}), ...(result !== undefined ? { result } : {}), rows, audits }));
		expect(actual).toEqual(observations.cases.find(row => row.id === item.id));
	});
}
