/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
vi.mock('node:crypto', () => ({ randomBytes: () => Buffer.from([8]) }));
import { generateInviteCode } from '../../../src/platform/invite-code.js';
const directory = new URL('../../../../../docs/superpowers/compatibility/invites/', import.meta.url);
test('fixed entropy and explicit clock match pinned generateInviteCode and secureRndstr', () => {
	const source = JSON.parse(readFileSync(new URL('observations.json', directory), 'utf8'));
	const corpus = JSON.parse(readFileSync(new URL('corpus.json', directory), 'utf8'));
	expect(generateInviteCode(corpus.now)).toBe(source.generatedCode);
});
