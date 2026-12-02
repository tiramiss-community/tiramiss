/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { compareUsedAtTies, createTicketNormalizer } from '../../helpers/admin-invite-comparison.js';

test('normalization preserves ticket and code identity across response, storage and audit', () => {
	const saved = [{ id: 'raw1', code: 'abcdefghSUFFIX' }, { id: 'raw2', code: 'ijklmnopSUFFIX' }];
	const normalize = createTicketNormalizer(saved, []);
	expect(normalize(saved)).toEqual([{ id: 'generated-1', code: 'RANDOM-1__SUFFIX' }, { id: 'generated-2', code: 'RANDOM-2__SUFFIX' }]);
	expect(normalize({ response: saved, state: saved, audit: { invitations: saved } })).toMatchObject({ response: normalize(saved), state: normalize(saved), audit: { invitations: normalize(saved) } });
	expect(normalize({ invitations: [...saved].reverse() })).not.toEqual(normalize({ invitations: saved }));
	expect(normalize({ invitations: [saved[0], saved[0]] })).not.toEqual(normalize({ invitations: saved }));
	expect(normalize([{ ...saved[0], code: saved[1].code }])).not.toEqual(normalize([saved[0]]));
});

test('usedAt comparison permits equal-key permutations while retaining group order and null placement', () => {
	const a = { id: 'a', usedAt: '2026-01-01' };
	const b = { id: 'b', usedAt: '2026-01-01' };
	const c = { id: 'c', usedAt: '2026-02-01' };
	const n = { id: 'n', usedAt: null };
	const m = { id: 'm', usedAt: null };
	for (const sort of ['+usedAt', '-usedAt']) {
		const expected = compareUsedAtTies({ sort }, { status: 200, result: [a, b, c, n, m] });
		expect(compareUsedAtTies({ sort }, { status: 200, result: [b, a, c, m, n] })).toEqual(expected);
		expect(compareUsedAtTies({ sort }, { status: 200, result: [c, a, b, n, m] })).not.toEqual(expected);
		expect(compareUsedAtTies({ sort }, { status: 200, result: [n, m, a, b, c] })).not.toEqual(expected);
		expect(compareUsedAtTies({ sort }, { status: 200, result: [a, c, b, n, m] })).not.toEqual(expected);
	}
	expect(compareUsedAtTies({}, { result: [b, a] })).toEqual({ result: [b, a] });
});
