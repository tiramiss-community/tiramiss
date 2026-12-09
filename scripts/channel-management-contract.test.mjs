/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
test('channel source observations reproduce pinned endpoint and packer methods', () => {
	execFileSync(process.execPath, ['docs/superpowers/compatibility/channel-management/source-probe.mjs', '--check'], { cwd: new URL('../', import.meta.url), stdio: 'pipe' });
});
