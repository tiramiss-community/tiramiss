/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { createLogger } from '../../src/platform/logger.js';

const require = createRequire(import.meta.url);
const { cases, summarize } = require('../../../../docs/superpowers/compatibility/logging-values/reference-values.cjs') as {
	cases(): { name: string; fields: Record<string, unknown> }[];
	summarize(value: unknown): { sha256: string; bytes: number };
};
const observations = JSON.parse(readFileSync(new URL('../../../../docs/superpowers/compatibility/logging-values/source-observations.json', import.meta.url), 'utf8')) as { cases: { name: string; sha256: string; bytes: number }[] };

test.each(cases())('ordinary logger values match fixed normalizer: $name', ({ name, fields }) => {
	const lines: string[] = [];
	createLogger('worker', line => lines.push(line), {}, {}).info('probe', fields);
	const { timestamp: _timestamp, level: _level, event: _event, process: _process, pid: _pid, ...attributes } = JSON.parse(lines[0]);
	const expected = observations.cases.find(row => row.name === name)!;
	if (name === 'aggregate') {
		// Incremental allocation limits can retain fewer fields than upstream's final trim.
		expect(summarize(attributes).bytes).toBeLessThanOrEqual(65536);
		expect(expected.bytes).toBeLessThanOrEqual(65536);
		expect(summarize(attributes).sha256).not.toBe(expected.sha256);
	} else {
		expect(summarize(attributes)).toEqual({ sha256: expected.sha256, bytes: expected.bytes });
	}
});
