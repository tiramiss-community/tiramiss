/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { renderUserFeedError } from '../../src/modules/user-feeds/public.js';
import { pinnedFeedErrorPage } from '../helpers/pinned-user-feeds.js';

test.each([undefined, '42P01', '<&>\'"', '$&'])('feed HTML errors preserve the literal upstream view and escaping for %s', code => {
	const id = '01234567-89ab-4cde-8fab-0123456789ab';
	expect(renderUserFeedError(code, id)).toBe(pinnedFeedErrorPage(code, id));
});
