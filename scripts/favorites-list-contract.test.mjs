/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFileSync } from 'node:child_process';
import test from 'node:test';
test('favorite endpoint pagination and pack wrapper reproduce pinned Git blobs', () => {
	execFileSync(process.execPath, [new URL('../docs/superpowers/compatibility/favorites-list/source-probe.mjs', import.meta.url).pathname], { stdio: 'pipe' });
});
