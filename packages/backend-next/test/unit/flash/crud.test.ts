/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFileSync } from 'node:child_process';
import { expect, test } from 'vitest';
import { createFlash, type FlashRow } from '../../../src/modules/flash/public.js';
import { createAccessRequest, InputInvalid } from '../../../src/modules/access/public.js';
import { ipRateActor } from '../../../src/platform/api-rate-limit.js';
import corpus from '../../../../../docs/superpowers/compatibility/flash/corpus.json' with { type: 'json' };
import observations from '../../../../../docs/superpowers/compatibility/flash/observations.json' with { type: 'json' };

test('literal pinned endpoint and packer observations reproduce without changes', () => {
	execFileSync(process.execPath, ['docs/superpowers/compatibility/flash/source-probe.mjs', '--check'], { cwd: new URL('../../../../../', import.meta.url), stdio: 'pipe' });
});
for (const item of corpus.cases) {
	test(`matches pinned source state and result: ${item.id}`, async () => {
		const sample = item as typeof item & { actor?: string | null; fail?: string; liked?: boolean; storedChange?: Partial<FlashRow> };
		let rows: FlashRow[] = [{ ...corpus.row, visibility: 'private', updatedAt: new Date(corpus.row.updatedAt) }];
		const audits: unknown[] = [];
		const fail = (name: string) => {
			if (sample.fail === name) {
				throw Error(`${name} unavailable`);
			}
		};
		const app = createFlash({
			now: () => Date.parse(corpus.time), newId: () => corpus.newId, createdAtFromId: () => Date.parse(corpus.createdAt),
			readActor: async () => ({ isSuspended: false, isModerator: sample.actor === 'moderator', isAdministrator: false, movedToUri: null, rateLimitFactor: 1 }),
			limit: async () => {},
			find: async id => {
				fail('find'); return rows.find(row => row.id === id) ?? null;
			},
			insert: async row => {
				fail('insert'); const saved = { ...row, likedCount: 0, ...sample.storedChange }; rows.push(saved); fail('refetch'); return saved;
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

test('write and audit clocks are sampled after their preceding asynchronous operations', async () => {
	for (const operation of ['create', 'update', 'delete'] as const) {
		let current = 100;
		let stamp: number | undefined;
		const row: FlashRow = { ...corpus.row, visibility: 'private', updatedAt: new Date(0) };
		const application = createFlash({
			now: () => current, newId: () => 'newflash', createdAtFromId: () => 0,
			readActor: async () => {
				current += 1000; return { isSuspended: false, isModerator: true, isAdministrator: false, movedToUri: null, rateLimitFactor: 1 };
			},
			limit: async () => {},
			find: async () => {
				current += 2000; return row;
			},
			insert: async value => {
				stamp = value.updatedAt.getTime(); return { ...value, likedCount: 0 };
			},
			update: async (_id, change) => {
				stamp = change.updatedAt.getTime();
			},
			delete: async () => {
				current += 4000;
			},
			load: async () => ({ user: {} }),
			ownerUsername: async () => {
				current += 3000; return 'alice';
			},
			audit: entry => {
				stamp = entry.occurredAtMs;
			},
		});
		await application[operation](createAccessRequest({ requireCredential: true, kind: 'write:flash' }, { userId: operation === 'delete' ? 'moderator' : 'alice', native: true }), operation === 'create' ? { title: '', summary: '', script: '', permissions: [] } : { flashId: 'flash' }, 100);
		expect(stamp).toBe(observations.clockCases.find(row => row.operation === operation)!.sampledAt);
	}
});

test('guest IP actor hashes preserve literal source IPv4, mapped IPv6, /64 and port fallback behavior', () => {
	for (const row of observations.ipHashes) {
		expect(ipRateActor(row.ip)).toBe(row.actor);
	}
});
