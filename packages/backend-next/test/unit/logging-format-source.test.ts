/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parseLoggingConfig } from '../../src/config/logging.js';
import { formatLog } from '../../src/platform/log-format.js';

const observations = JSON.parse(readFileSync(new URL('../../../../docs/superpowers/compatibility/logging-formats/source-observations.json', import.meta.url), 'utf8')) as {
	selections: { input: unknown; backend?: string; error?: string }[];
	pretty: { level: 'debug' | 'info' | 'warn' | 'error'; withLogTime: boolean; prefix: string }[];
};

test.each(observations.selections.filter(row => row.input != null && row.input !== '__undefined'))('explicit format selection matches fixed runtime: $input', row => {
	if (row.error) {
		expect(() => parseLoggingConfig({ format: row.input })).toThrow();
	} else {
		expect(parseLoggingConfig({ format: row.input })?.format).toBe(row.backend === 'PrettyConsoleBackend' ? 'pretty' : 'json');
	}
});

test.each(observations.pretty)('pretty labels and optional local clock match fixed backend: $level / $withLogTime', row => {
	// Use the same displayed local clock as the source probe's explicit UTC run.
	expect(formatLog({ timestamp: '2026-12-03T03:04:05', level: row.level, event: 'process.ready', process: 'http', pid: 42 }, 'pretty', row.withLogTime)).toBe(row.prefix);
});
