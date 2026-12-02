/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { createTestDatabase } from '../helpers/database.js';

test('promo source probe keeps one JSON stdout value when a real slow-query diagnostic fires', async () => {
	const database = await createTestDatabase();
	try {
		const child = spawnSync(process.execPath, [fileURLToPath(new URL('../../../../docs/superpowers/compatibility/promo/source-probe.mjs', import.meta.url)), '--pg'], {
			input: JSON.stringify({ database: database.config.database, cases: [], observeSlowDiagnostic: true }), encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL',
		});
		expect(child.error).toBeUndefined();
		expect(child.status, child.stderr).toBe(0);
		expect(JSON.parse(child.stdout)).toEqual([]);
		expect(child.stderr).toContain('db.query-slow');
	} finally {
		await database.close();
	}
});
