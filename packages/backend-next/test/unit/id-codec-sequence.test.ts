/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { expect, test } from 'vitest';
import { createIdCodec } from '../../src/platform/id-codec.js';

test.each([
	['aid', 2, 'aidx'],
	['aidx', 4, 'aid'],
] as const)('separate %s codecs share the same per-format sequence', (method, digits, other) => {
	const time = Date.UTC(2026, 0, 1);
	const first = createIdCodec(method);
	const second = createIdCodec(method);
	const one = first.newId(time);
	createIdCodec(other).newId(time);
	const two = second.newId(time);
	const three = first.newId(time);
	const suffix = (id: string) => Number.parseInt(id.slice(-digits), 36);
	const capacity = 36 ** digits;

	expect(two.slice(0, -digits)).toBe(one.slice(0, -digits));
	expect(three.slice(0, -digits)).toBe(one.slice(0, -digits));
	expect(suffix(two)).toBe((suffix(one) + 1) % capacity);
	expect(suffix(three)).toBe((suffix(one) + 2) % capacity);
});
