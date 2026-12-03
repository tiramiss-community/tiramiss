/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createBubbleGame } from '../../../src/modules/bubble-game/public.js';
import { createAccessRequest } from '../../../src/modules/access/public.js';
const now = 1800000000000;
const input = { score: 123, seed: String(now), logs: [[1, 2.5], []], gameMode: 'normal', gameVersion: 7 };

function fixture() {
	const insert = vi.fn(async (_row: import('../../../src/modules/bubble-game/public.js').BubbleGameRow) => {});
	const limit = vi.fn(async () => {});
	const ranking = vi.fn(async () => [{ id: 'record', score: 123, user: { id: 'alice' } }]);
	return { insert, limit, ranking, app: createBubbleGame({ insert, limit, ranking, newId: () => 'newrecord', readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false, rateLimitFactor: 1 }) }) };
}

const access = () => createAccessRequest({ requireCredential: true, kind: 'write:account' }, { userId: 'alice', native: true });
for (const age of [0, 18000000, 17999999]) {
	test(`accepts seed age ${age} and preserves every submitted field`, async () => {
		const f = fixture();
		await f.app.register(access(), { ...input, seed: `${now - age}suffix` }, () => now);
		expect(f.insert).toHaveBeenCalledWith({ ...input, seed: `${now - age}suffix`, id: 'newrecord', userId: 'alice', seededAt: new Date(now - age), isVerified: false });
	});
}
for (const age of [-1, 18000001]) {
	test(`rejects seed age ${age} before saving`, async () => {
		const f = fixture();
		await expect(f.app.register(access(), { ...input, seed: String(now - age) }, () => now)).rejects.toMatchObject({ code: 'INVALID_SEED', id: 'eb627bc7-574b-4a52-a860-3c3eae772b88' });
		expect(f.insert).not.toHaveBeenCalled();
	});
}
test('retains invalid-date seed handling at the persistence boundary', async () => {
	const f = fixture();
	f.insert.mockRejectedValueOnce(Error('invalid date'));
	await expect(f.app.register(access(), { ...input, seed: 'NaN' }, () => now)).rejects.toThrow('invalid date');
	expect(f.insert.mock.calls[0][0].seededAt.getTime()).toBeNaN();
});
test('rate limiting precedes input validation and persistence failure propagates', async () => {
	const f = fixture();
	f.limit.mockRejectedValueOnce(Error('quota'));
	await expect(f.app.register(access(), {}, () => now)).rejects.toThrow('quota');
	expect(f.insert).not.toHaveBeenCalled();
	f.insert.mockRejectedValueOnce(Error('database'));
	await expect(f.app.register(access(), input, () => now)).rejects.toThrow('database');
});
test('ranking receives the strict seven-day cutoff and game mode', async () => {
	const f = fixture();
	expect(await f.app.ranking({ gameMode: 'normal' }, now)).toEqual([{ id: 'record', score: 123, user: { id: 'alice' } }]);
	expect(f.ranking).toHaveBeenCalledWith('normal', new Date(now - 604800000), now);
});

test('samples the seed and ID clock after an asynchronous gate completes', async () => {
	let instant = now;
	const insert = vi.fn(async (_row: import('../../../src/modules/bubble-game/public.js').BubbleGameRow) => {});
	const app = createBubbleGame({ insert, readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false, rateLimitFactor: 1 }), limit: async () => {
 instant += 100; 
}, newId: time => String(time), ranking: async () => [] });
	await app.register(access(), { ...input, seed: String(now + 50) }, () => instant);
	expect(insert.mock.calls[0][0].id).toBe(String(now + 100));
	instant = now;
	await expect(app.register(access(), { ...input, seed: String(now - 18000000) }, () => instant)).rejects.toMatchObject({ code: 'INVALID_SEED' });
});
