/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { spawnSync } from 'node:child_process';
import { expect, test } from 'vitest';

test.each(['json', 'pretty'])('built ordinary %s logger stays bounded and continues after cyclic and broad values', format => {
	const child = spawnSync(process.execPath, ['--max-old-space-size=64', '--input-type=module', '-e', `
		import { createLogger } from './built/platform/logger.js';
		const logger = createLogger('worker', undefined, { format: '${format}' }, { NODE_ENV: 'production' });
		let reads = 0;
		const item = { get text() { reads++; return '\\u0000'.repeat(8192); } };
		const wide = Object.create(null);
		for (let index = 99999; index >= 0; index--) {
			wide[String(index).padStart(6, '0')] = index;
		}
		const fields = { aWide: wide, matrix: Array.from({ length: 100 }, () => Array.from({ length: 100 }, () => item)) };
		fields.self = fields;
		logger.error('job.failed', fields);
		logger.info('still.running', { reads });
	`], { cwd: process.cwd(), encoding: 'utf8', timeout: 10_000 });
	expect(child.error).toBeUndefined();
	expect(child.status, child.stderr).toBe(0);
	const lines = child.stdout.trim().split('\n');
	expect(lines).toHaveLength(2);
	expect(Buffer.byteLength(lines[0])).toBeLessThan(66_000);
	const first = format === 'json' ? JSON.parse(lines[0]) : JSON.parse(lines[0].slice(lines[0].indexOf(' {') + 1));
	expect(first.aWide).toMatchObject({ '000000': 0, '000099': 99, '[Truncated]': '[Truncated]' });
	expect(first.aWide).not.toHaveProperty('099999');
	expect(Object.keys(first.aWide)).toHaveLength(101);
	if (format === 'json') {
		expect(JSON.parse(lines[1])).toMatchObject({ event: 'still.running', reads: 2 });
	} else {
		expect(lines[1]).toContain('still.running {"reads":2}');
	}
});
